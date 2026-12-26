"""Create a standalone signed APK using the standard OpenWrt hook bodies."""
import json
from pathlib import Path
import re
import shutil
import subprocess


ABI = "6e9f98c8ca76ee6e4a86712745f46733"
DEPENDENCY = "kernel=7.3.9~" + ABI + "-r1"


def run(args, **kwargs):
    return subprocess.run([str(x) for x in args], check=True, **kwargs)


def hooks(directory, name):
    assert re.fullmatch(r"[a-z0-9-]+", name)
    directory.mkdir(parents=True, exist_ok=True)
    post = '''#!/bin/sh
[ "${IPKG_NO_SCRIPT}" = "1" ] && exit 0
[ -s "${IPKG_INSTROOT}/lib/functions.sh" ] || exit 0
. ${IPKG_INSTROOT}/lib/functions.sh
export root="${IPKG_INSTROOT}"
export pkgname="NAME"
add_group_and_user
default_postinst
'''.replace("NAME", name)
    pre = '''#!/bin/sh
[ -s "${IPKG_INSTROOT}/lib/functions.sh" ] || exit 0
. ${IPKG_INSTROOT}/lib/functions.sh
export root="${IPKG_INSTROOT}"
export pkgname="NAME"
default_prerm
'''.replace("NAME", name)
    scripts = {"post-install": post, "post-upgrade": "#!/bin/sh\nexport PKG_UPGRADE=1\n" + post.split("\n", 1)[1],
               "pre-deinstall": pre}
    for key, value in scripts.items():
        (directory / key).write_text(value)
        (directory / key).chmod(0o755)
    return scripts


def package(apk, module, payload, output, key, script_dir, *, name="kmod-mtd-rw", version="7.3.9.2021.02.28~e8776739-r1"):
    payload.mkdir(parents=True, exist_ok=True)
    module_dest = payload / "lib/modules/7.3.9/mtd-rw.ko"
    module_dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(module, module_dest)
    module_dest.chmod(0o644)
    listing = payload / ("lib/apk/packages/" + name + ".list")
    listing.parent.mkdir(parents=True, exist_ok=True)
    listing.write_text("/lib/modules/7.3.9/mtd-rw.ko\n")
    listing.chmod(0o644)
    for directory in [payload, *[p for p in payload.rglob("*") if p.is_dir()]]:
        directory.chmod(0o755)
    scripts = hooks(script_dir, name)
    args = ["fakeroot", apk, "mkpkg", "--sign-key", key]
    for field, value in {
        "name": name, "version": version, "tags": "openwrt:section=kernel",
        "description": "MTD write-enabler maintenance module", "arch": "aarch64_cortex-a53",
        "license": "GPL-2.0", "origin": "feeds/packages/kernel/mtd-rw",
        "maintainer": "Joseph C. Lehner <joseph.c.lehner@gmail.com>",
        "provides": name + "-any", "depends": DEPENDENCY,
    }.items():
        args += ["--info", field + ":" + value]
    for script in scripts:
        args += ["--script", script + ":" + str(script_dir / script)]
    args += ["--files", payload, "--output", output]
    run(args)


def inspect(apk, package_file, keys, *, name="kmod-mtd-rw", version="7.3.9.2021.02.28~e8776739-r1"):
    result = run([apk, "--keys-dir", keys, "verify", package_file], capture_output=True, text=True)
    metadata = run([apk, "--keys-dir", keys, "adbdump", "--format", "json", package_file],
                   capture_output=True, text=True)
    data = json.loads(metadata.stdout)
    info = data["info"]
    assert info["name"] == name and info["version"] == version
    assert info["arch"] == "aarch64_cortex-a53"
    assert info["depends"] == [DEPENDENCY], info["depends"]
    files = []
    for entry in data["paths"]:
        acl = entry["acl"]
        assert acl["user"] == "root" and acl["group"] == "root", acl
        assert (int(acl["mode"], 8) if isinstance(acl["mode"], str) else acl["mode"]) == 0o755
        for file in entry.get("files", []):
            acl = file["acl"]
            assert acl["user"] == "root" and acl["group"] == "root", acl
            assert (int(acl["mode"], 8) if isinstance(acl["mode"], str) else acl["mode"]) == 0o644
            files.append((entry.get("name", "") + "/" + file["name"]).lstrip("/"))
    assert set(files) == {"lib/modules/7.3.9/mtd-rw.ko", "lib/apk/packages/" + name + ".list"}, files
    return data, result.stdout + result.stderr


def selftest(apk, root):
    root.mkdir(parents=True, exist_ok=True)
    (root / "keys").mkdir(exist_ok=True)
    key = root / "private-key.pem"
    run(["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", key])
    key.chmod(0o600)
    run(["openssl", "ec", "-in", key, "-pubout", "-out", root / "keys/public-key.pem"])
    dummy = root / "signature-fixture-not-a-kernel-module.txt"
    dummy.write_text("Signature and package metadata self-test; never install this file.\n")
    target = root / "av5-signing-selftest.apk"
    package(apk, dummy, root / "payload", target, key, root / "hooks",
            name="av5-signing-selftest", version="1.0-r0")
    data, _ = inspect(apk, target, root / "keys", name="av5-signing-selftest", version="1.0-r0")
    (root / "extracted").mkdir(exist_ok=True)
    run([apk, "--keys-dir", root / "keys", "extract", "--destination", root / "extracted", target],
        capture_output=True)
    assert (root / "extracted/lib/modules/7.3.9/mtd-rw.ko").read_bytes() == dummy.read_bytes()
    wrong = root / "wrong-kernel-fixture.apk"
    run(["fakeroot", apk, "mkpkg", "--sign-key", key, "--info", "name:av5-signing-selftest",
         "--info", "version:1.0-r0", "--info", "arch:aarch64_cortex-a53", "--info", "license:GPL-2.0",
         "--info", "depends:kernel=7.3.10~" + ABI + "-r1", "--files", root / "payload", "--output", wrong])
    try:
        inspect(apk, wrong, root / "keys", name="av5-signing-selftest", version="1.0-r0")
    except AssertionError:
        pass
    else:
        raise AssertionError("Wrong kernel dependency was not rejected")
    return {"direct_package_signing_verified": True, "strict_signature_verified": True,
            "dependency_schema_verified": True, "payload_root_ownership_verified": True,
            "standard_openwrt_hooks_packaged": True, "payload_roundtrip_verified": True,
            "wrong_kernel_dependency_rejected": True}
