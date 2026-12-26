#!/usr/bin/env bash
set -euo pipefail
export LANG=C.UTF-8 LC_ALL=C
control_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
record_dir="${GITHUB_WORKSPACE:?}/build-record"
mkdir -p "$record_dir"
case "${1:-}" in
references|tools|kernel|module)
    python3 "$control_dir/fast_build.py" "$1" 2>&1 | tee "$record_dir/fast-$1.log"
    ;;
*) echo 'Expected references/tools/kernel/module' >&2; exit 2 ;;
esac
