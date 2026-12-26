"""Build one AV5 external module from verified original kernel references."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import zipfile

from package_stage import inspect, package, selftest


CONTROL = Path(__file__).resolve().parent
INPUTS = json.loads((CONTROL / "fast-inputs.json").read_text())
WORK = Path(os.environ["RUNNER_TEMP"]) / "av5-module-fast"
RECORD = Path(os.environ["GITHUB_WORKSPACE"]) / "build-record"
OUTPUT = Path(os.environ["GITHUB_WORKSPACE"]) / "module-output"
REF = WORK / "reference"
DOWNLOADS = WORK / "downloads"


def sha(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def run(args, **kwargs):
    return subprocess.run([str(x) for x in args], check=True, **kwargs)


def output(args):
    return run(args, capture_output=True, text=True).stdout.strip()


def save(name, data):
    (RECORD / name).write_text(json.dumps(data, indent=2) + "\n")


def fetch(name, urls, expected):
    path = DOWNLOADS / name
    if path.exists() and sha(path) == expected:
        return path
    errors = []
    for url in urls:
        try:
            run(["curl", "--fail", "--location", "--connect-timeout", "15", "--max-time", "180",
                 "--retry", "1", "--output", path, url])
            if sha(path) != expected:
                raise RuntimeError("SHA256 mismatch: " + name)
            return path
        except (subprocess.CalledProcessError, RuntimeError) as exc:
            errors.append(str(exc))
    raise RuntimeError("Cannot fetch verified " + name + ": " + "; ".join(errors))


def config(path):
    values = {}
    for line in path.read_text().splitlines():
        if line.startswith("CONFIG_") and "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
        elif line.startswith("# CONFIG_") and line.endswith(" is not set"):
            values[line[2:-11]] = "n"
    return values


def ensure_kernel_config(path):
    before, after = config(REF / "kernel.config"), config(path)
    changes = {k: [before.get(k), after.get(k)] for k in before.keys() | after.keys()
               if before.get(k) != after.get(k)}
    assert set(changes) <= {"CONFIG_CC_VERSION_TEXT"}, changes
    assert after["CONFIG_GCC_VERSION"] == "140300"
    save("kernel-configuration-changes.json", changes)


def references():
    repo = os.environ["GITHUB_REPOSITORY"]
    assert repo == "2686031441-dotcom/ZWRT"
    prefix = ["gh", "api", "repos/" + repo]
    run_info = json.loads(output(prefix[:-1] + [prefix[-1] + "/actions/runs/" + str(INPUTS["reference_run"])]))
    assert run_info["head_sha"] == INPUTS["reference_commit"]
    assert run_info["conclusion"] == "failure"
    artifact = json.loads(output(prefix[:-1] + [prefix[-1] + "/actions/artifacts/" + str(INPUTS["reference_artifact"])]))
    assert artifact["workflow_run"]["id"] == INPUTS["reference_run"]
    assert artifact["workflow_run"]["head_sha"] == INPUTS["reference_commit"]
    assert artifact["digest"] == "sha256:" + INPUTS["reference_artifact_sha256"]
    archive = WORK / "reference.zip"
    with archive.open("wb") as stream:
        run(["gh", "api", "--allow-escape-sequences", prefix[-1] + "/actions/artifacts/" +
             str(INPUTS["reference_artifact"]) + "/zip"], stdout=stream)
    assert sha(archive) == INPUTS["reference_artifact_sha256"]
    REF.mkdir(exist_ok=True)
    with zipfile.ZipFile(archive) as zipped:
        for name, expected in INPUTS["reference_files"].items():
            candidates = [n for n in zipped.namelist() if n.rsplit("/", 1)[-1] == name]
            assert len(candidates) == 1, name
            (REF / name).write_bytes(zipped.read(candidates[0]))
            assert sha(REF / name) == expected, name
    assert (REF / "source-commit.txt").read_text().strip() == INPUTS["source_commit"]
    assert (REF / "kernel.vermagic").read_text().strip() == INPUTS["kernel_abi"]
    values = config(REF / "kernel.config")
    assert values["CONFIG_GCC_VERSION"] == "140300"
    assert values.get("CONFIG_RANDSTRUCT_NONE") == "y"
    assert values.get("CONFIG_LTO_NONE") == "y"
    assert values.get("CONFIG_MODULE_SIG", "n") == "n"
    assert values.get("CONFIG_MODVERSIONS", "n") == "n"
    assert values.get("CONFIG_TRIM_UNUSED_KSYMS", "n") == "n"
    assert values.get("CONFIG_GCC_PLUGINS", "n") == "n"
    assert values.get("CONFIG_DEBUG_INFO_BTF_MODULES", "n") == "n"
    for name in INPUTS["reference_files"]:
        shutil.copyfile(REF / name, RECORD / ("reference-" + name))
    save("reference-verification.json", {"run": INPUTS["reference_run"],
         "commit": INPUTS["reference_commit"], "artifact_digest_verified": True,
         "kernel_abi": INPUTS["kernel_abi"], "files": INPUTS["reference_files"]})


def tools():
    toolchain_tar = fetch("toolchain.tar.zst", [INPUTS["toolchain_url"]], INPUTS["toolchain_sha256"])
    toolchain = WORK / "toolchain"
    toolchain.mkdir(exist_ok=True)
    run(["tar", "--zstd", "-xf", toolchain_tar, "-C", toolchain])
    compilers = list(toolchain.rglob("aarch64-openwrt-linux-musl-gcc"))
    assert len(compilers) == 1, compilers
    compiler = compilers[0]
    assert output([compiler, "-dumpfullversion"]) == "14.3.0"
    assert output([compiler, "-dumpmachine"]) == "aarch64-openwrt-linux-musl"
    cross = str(compiler)[:-3]
    assert output([cross + "as", "--version"]).splitlines()[0].endswith("2.44")
    assert output([cross + "ld", "--version"]).splitlines()[0].endswith("2.44")
    (WORK / "compiler-path.txt").write_text(str(compiler))
    save("toolchain-verification.json", {"url": INPUTS["toolchain_url"],
         "sha256": sha(toolchain_tar), "version": "14.3.0", "target": "aarch64-openwrt-linux-musl",
         "banner": output([compiler, "--version"]).splitlines()[0], "binutils_version": "2.44"})
    apk_tar = fetch("apk-source.tar.gz", ["https://codeload.github.com/alpinelinux/apk-tools/tar.gz/" +
                    INPUTS["apk_source_commit"]], INPUTS["apk_source_sha256"])
    source = WORK / "apk-source"
    source.mkdir(exist_ok=True)
    run(["tar", "-xzf", apk_tar, "-C", source, "--strip-components=1"])
    pytools = WORK / "python"
    run(["python3", "-m", "pip", "install", "--disable-pip-version-check", "--no-deps", "--target",
         pytools, "meson==1.9.1"])
    env = dict(os.environ, VERSION="3.0.5", PYTHONPATH=str(pytools))
    run(["python3", "-m", "mesonbuild.mesonmain", "setup", WORK / "apk-build", source,
         "-Ddefault_library=static", "-Dcrypto_backend=openssl", "-Durl_backend=wget", "-Dhelp=disabled",
         "-Ddocs=disabled", "-Dlua=disabled", "-Dpython=disabled", "-Dtests=disabled", "-Dzstd=disabled"], env=env)
    run(["python3", "-m", "mesonbuild.mesonmain", "compile", "-C", WORK / "apk-build", "-j4"], env=env)
    apk = WORK / "apk-build/src/apk"
    save("package-selftest.json", selftest(apk, WORK / "package-selftest"))


def prepare_kernel():
    source_tar = fetch("source.tar.gz", ["https://codeload.github.com/fxfall/ZWRT/tar.gz/" +
                       INPUTS["source_commit"]], INPUTS["source_archive_sha256"])
    source = WORK / "source"
    source.mkdir(exist_ok=True)
    run(["tar", "-xzf", source_tar, "-C", source, "--strip-components=1"])
    cached = Path(os.environ["RUNNER_TEMP"]) / "zwrt-source/dl/linux-7.3.9.tar.xz"
    if cached.exists() and sha(cached) == INPUTS["kernel_archive_sha256"]:
        kernel_tar = DOWNLOADS / "linux-7.3.9.tar.xz"
        shutil.copyfile(cached, kernel_tar)
    else:
        kernel_tar = fetch("linux-7.3.9.tar.xz", [
            "https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.9.tar.xz",
            "https://sources.cdn.openwrt.org/linux-7.3.9.tar.xz",
            "https://mirrors.ustc.edu.cn/kernel.org/linux/kernel/v7.x/linux-7.3.9.tar.xz",
        ], INPUTS["kernel_archive_sha256"])
    kernel_parent = WORK / "kernel"
    kernel_parent.mkdir(exist_ok=True)
    run(["tar", "-xJf", kernel_tar, "-C", kernel_parent])
    kernel = kernel_parent / "linux-7.3.9"
    assert kernel.is_dir()
    for relative in ["target/linux/generic/files", "target/linux/zte/files"]:
        run(["cp", "-a", str(source / relative) + "/.", str(kernel) + "/"])
    for patch in INPUTS["patches"]:
        path = source / patch["path"]
        assert sha(path) == patch["sha256"], patch["path"]
        run(["patch", "-f", "-p1", "-d", kernel, "-i", path])
    shutil.copyfile(REF / "kernel.config", kernel / ".config")
    compiler = Path((WORK / "compiler-path.txt").read_text())
    cross = str(compiler)[:-3]
    make = ["make", "-C", kernel, "-j4", "ARCH=arm64", "CROSS_COMPILE=" + cross,
            "KBUILD_BUILD_VERSION=0", "KBUILD_BUILD_USER=", "KBUILD_BUILD_HOST="]
    run(make + ["olddefconfig"])
    ensure_kernel_config(kernel / ".config")
    run(make + ["modules_prepare"])
    ensure_kernel_config(kernel / ".config")
    assert output(make + ["--no-print-directory", "-s", "kernelrelease"]).splitlines()[-1] == "7.3.9"
    shutil.copyfile(REF / "Module.symvers", kernel / "Module.symvers")
    shutil.copyfile(kernel / ".config", RECORD / "kernel.config")
    shutil.copyfile(REF / "kernel.vermagic", RECORD / "kernel.vermagic")
    shutil.copyfile(REF / "Module.symvers", RECORD / "Module.symvers")
    save("kernel-preparation.json", {"source_commit": INPUTS["source_commit"],
         "source_archive_sha256": sha(source_tar), "kernel_archive_sha256": sha(kernel_tar),
         "original_patch_order_and_hashes_verified": True, "patch_count": len(INPUTS["patches"]),
         "only_compiler_banner_change_permitted": True, "full_kernel_rebuild": False})


def build_module():
    compiler = Path((WORK / "compiler-path.txt").read_text())
    cross = str(compiler)[:-3]
    kernel = WORK / "kernel/linux-7.3.9"
    module = WORK / "module"
    module.mkdir(exist_ok=True)
    src = fetch("mtd-rw.c", ["https://raw.githubusercontent.com/jclehner/mtd-rw/" +
                INPUTS["module_source_commit"] + "/mtd-rw.c"], INPUTS["module_source_sha256"])
    shutil.copyfile(src, module / "mtd-rw.c")
    (module / "Makefile").write_text("obj-m += mtd-rw.o\n")
    run(["make", "-C", kernel, "-j4", "ARCH=arm64", "CROSS_COMPILE=" + cross,
         "M=" + str(module), "CONFIG_MTD_RW=m", "KBUILD_BUILD_VERSION=0", "modules"])
    ensure_kernel_config(kernel / ".config")
    assert sha(module / "mtd-rw.c") == INPUTS["module_source_sha256"]
    assert output(["modinfo", "-F", "vermagic", module / "mtd-rw.ko"]) == INPUTS["module_vermagic"]
    assert output(["modinfo", "-F", "name", module / "mtd-rw.ko"]) == "mtd_rw"
    assert output(["modinfo", "-F", "depends", module / "mtd-rw.ko"]) == ""
    symbols = {line.split()[1] for line in (REF / "Module.symvers").read_text().splitlines() if line.strip()}
    imports = {line.split()[-1] for line in output([cross + "nm", "-u", module / "mtd-rw.ko"]).splitlines() if line.strip()}
    assert not (imports - symbols), sorted(imports - symbols)
    OUTPUT.mkdir(exist_ok=True)
    (OUTPUT / "keys").mkdir(exist_ok=True)
    shutil.copyfile(module / "mtd-rw.ko", OUTPUT / "mtd-rw.ko")
    packed_module = WORK / "packaged-mtd-rw.ko"
    shutil.copyfile(module / "mtd-rw.ko", packed_module)
    env = dict(os.environ, CROSS=cross, NO_RENAME="1")
    run(["bash", WORK / "source/scripts/strip-kmod.sh", packed_module], env=env)
    key = WORK / "private-key.pem"
    run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", key])
    key.chmod(0o600)
    run(["openssl", "ec", "-in", key, "-pubout", "-out", OUTPUT / "keys/public-key.pem"])
    apk = WORK / "apk-build/src/apk"
    target = OUTPUT / "kmod-mtd-rw-7.3.9.2021.02.28~e8776739-r1.apk"
    package(apk, packed_module, WORK / "payload", target, key, WORK / "hooks")
    metadata, signature_log = inspect(apk, target, OUTPUT / "keys")
    save("package-metadata.json", metadata)
    (RECORD / "package-signature.txt").write_text(signature_log)
    (RECORD / "module-info.txt").write_text(output(["modinfo", OUTPUT / "mtd-rw.ko"]) + "\n")
    save("module-imports.json", sorted(imports))
    binary = (OUTPUT / "mtd-rw.ko").read_bytes()
    assert binary[:6] == b"\x7fELF\x02\x01" and struct.unpack_from("<H", binary, 18)[0] == 183
    report = {"source_commit": INPUTS["source_commit"], "module_source_commit": INPUTS["module_source_commit"],
              "module_source_sha256": INPUTS["module_source_sha256"], "kernel_version": "7.3.9",
              "kernel_abi": INPUTS["kernel_abi"], "module_vermagic": INPUTS["module_vermagic"],
              "package_kernel_dependency": metadata["info"]["depends"][0],
              "kernel_reference_run": INPUTS["reference_run"], "kernel_reference_artifact_verified": True,
              "module_imports_verified": sorted(imports), "package_signature_verified": True,
              "package": target.name, "package_sha256": sha(target),
              "module_sha256": sha(OUTPUT / "mtd-rw.ko"), "packaged_module_sha256": sha(packed_module),
              "public_key_sha256": sha(OUTPUT / "keys/public-key.pem"),
              "build_method": "prepared original kernel headers and symbols with prebuilt GCC 14.3.0",
              "firmware_image_built": False, "router_connected_or_flashed": False}
    (OUTPUT / "verification.json").write_text(json.dumps(report, indent=2) + "\n")
    for name in ["package-metadata.json", "package-signature.txt", "module-info.txt", "kernel-configuration-changes.json"]:
        shutil.copyfile(RECORD / name, OUTPUT / name)
    files = sorted(p for p in OUTPUT.rglob("*") if p.is_file())
    (OUTPUT / "SHA256SUMS.txt").write_text("".join(sha(p) + "  " + p.relative_to(OUTPUT).as_posix() + "\n" for p in files))
    run(["sha256sum", "-c", "SHA256SUMS.txt"], cwd=OUTPUT)
    print(json.dumps(report, indent=2))


def main():
    for directory in [WORK, RECORD, DOWNLOADS]:
        directory.mkdir(parents=True, exist_ok=True)
    phases = {"references": references, "tools": tools, "kernel": prepare_kernel, "module": build_module}
    phases[sys.argv[1]]()


if __name__ == "__main__":
    main()
