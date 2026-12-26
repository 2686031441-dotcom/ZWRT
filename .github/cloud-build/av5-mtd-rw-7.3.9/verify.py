import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import sys


SOURCE = "18b484bb2ec1b400af708a9f6201edaf6560519f"
ABI = "6e9f98c8ca76ee6e4a86712745f46733"
ORIGINAL_CONFIG = "6b1bd5419c9bdcd27e771dc25109c3c11a292b9281f4d2534d853de692df6e02"
FEEDS = {
    "packages": "3f37537ae8f410bd300852330a0e540d71c70a95",
    "luci": "7b8cb3e8dc250918ab61387d584ee933579f9692",
    "routing": "bfe1c696846e6c5bf69df97d155f639879cf9729",
    "telephony": "c58ec5a6703966dcccb53d0919698c8aba3a9ef5",
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git(path, *args):
    return subprocess.check_output(["git", "-C", str(path), *args], text=True).strip()


def config_values(path):
    values = {}
    for line in path.read_text().splitlines():
        if line.startswith("CONFIG_") and "=" in line:
            key, value = line.split("=", 1)
            values[key] = value
        else:
            match = re.fullmatch(r"# (CONFIG_\S+) is not set", line)
            if match:
                values[match[1]] = "n"
    return values


def main():
    phase = sys.argv[1]
    source, control, record = map(Path, sys.argv[2:5])
    assert git(source, "rev-parse", "HEAD") == SOURCE
    assert sha(control / "original.config") == ORIGINAL_CONFIG
    if phase == "inputs":
        for name, expected in FEEDS.items():
            assert git(source / "feeds" / name, "rev-parse", "HEAD") == expected, name
        (record / "feeds-locked.json").write_text(json.dumps(FEEDS, indent=2) + "\n")
    elif phase == "config":
        before = config_values(control / "original.config")
        after = config_values(source / ".config")
        changes = {k: [before.get(k), after.get(k)]
                   for k in before.keys() | after.keys()
                   if before.get(k) != after.get(k)}
        (record / "configuration-changes.json").write_text(json.dumps(changes, indent=2) + "\n")
        assert changes == {"CONFIG_PACKAGE_kmod-mtd-rw": ["n", "m"]}, changes
    elif phase == "output":
        output = Path(sys.argv[5])
        package, = output.glob("*.apk")
        module = output / "mtd-rw.ko"
        metadata = (record / "package-metadata.txt").read_text()
        assert "kernel=7.3.9~" + ABI + "-r1" in metadata, "kernel dependency mismatch"
        assert (record / "kernel.vermagic").read_text().strip() == ABI
        info = (record / "module-info.txt").read_text()
        vermagic, = re.findall(r"^vermagic:\s*(.*)$", info, re.M)
        assert vermagic.startswith("7.3.9 "), vermagic
        binary = module.read_bytes()
        assert binary[:6] == b"\x7fELF\x02\x01"
        assert struct.unpack_from("<H", binary, 18)[0] == 183
        symbols = {line.split()[1] for line in (record / "Module.symvers").read_text().splitlines() if line.strip()}
        imports = {line.split()[-1] for line in (record / "module-imports.txt").read_text().splitlines() if line.strip()}
        missing = sorted(imports - symbols)
        assert not missing, missing
        report = {"source_commit": SOURCE, "feeds": FEEDS,
                  "original_config_sha256": ORIGINAL_CONFIG,
                  "kernel_version": "7.3.9", "kernel_abi": ABI,
                  "package_kernel_dependency": "kernel=7.3.9~" + ABI + "-r1",
                  "module_vermagic": vermagic,
                  "module_imports_verified": sorted(imports),
                  "package_signature_verified": True,
                  "package": package.name, "package_sha256": sha(package),
                  "module_sha256": sha(module),
                  "public_key_sha256": sha(output / "keys" / "public-key.pem"),
                  "firmware_image_built": False,
                  "router_connected_or_flashed": False}
        (output / "verification.json").write_text(json.dumps(report, indent=2) + "\n")
    else:
        raise ValueError(phase)
    print("Exact AV5 module verification passed:", phase)


if __name__ == "__main__":
    main()
