#!/usr/bin/env bash
set -euo pipefail
# Generic templates already tracked on next. Never use a device dump.
cd "${GITHUB_WORKSPACE:?}/package/firmware/zte/flies"
for file in sr1010-header.bin sr1010-uboot.bin; do
    [[ -f "$file" && ! -L "$file" ]] || { echo "Missing regular SR1010 template: $file" >&2; exit 1; }
done
sha256sum --strict --check - <<'HASHES'
222ae685f2e2d234c69a73a0cbe23a63ec3d36c617723986160b19cae24fa120  sr1010-header.bin
fa9e0c74a1f2f3b8e497875b7756432bd6ad8ddc97379d2770c4bf9fa5a73552  sr1010-uboot.bin
HASHES
{
    printf 'SR1010_UBOOT_BIN=%s/sr1010-uboot.bin\n' "$PWD"
    printf 'SR1010_HEADER_BIN=%s/sr1010-header.bin\n' "$PWD"
} >> "${GITHUB_ENV:?}"
