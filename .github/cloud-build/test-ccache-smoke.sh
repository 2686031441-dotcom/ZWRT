#!/usr/bin/env bash
set -euo pipefail
control_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
case_root=$(mktemp -d /tmp/zwrt-ccache-test.XXXXXX)
trap 'rm -rf -- "$case_root"' EXIT
export GITHUB_WORKSPACE="$case_root/workspace"
export RUNNER_TEMP="$case_root/av5"
export GITHUB_STEP_SUMMARY="$case_root/summary.md"
export CCACHE_DIR="$RUNNER_TEMP/zwrt-source/.ccache"
export CCACHE_BASEDIR="$RUNNER_TEMP/zwrt-source"
export CCACHE_COMPILERCHECK=content CCACHE_SLOPPINESS=
unset CCACHE_MAXSIZE
real_cc=$(command -v gcc)
cache=$(command -v ccache)
mkdir -p "$GITHUB_WORKSPACE/build-record" "$RUNNER_TEMP/zwrt-source/tools"
printf '{"ccache":true}\n' > "$GITHUB_WORKSPACE/build-record/selection.json"
printf '#include "value.h"\nint value(void) { return VALUE; }\n' > "$RUNNER_TEMP/zwrt-source/test.c"
printf '#define VALUE 1\n' > "$RUNNER_TEMP/zwrt-source/value.h"
printf '#!/bin/sh\nexec "%s" "$@"\n' "$real_cc" > "$RUNNER_TEMP/zwrt-source/tools/gcc"
chmod +x "$RUNNER_TEMP/zwrt-source/tools/gcc"
prepare_and_check_limit() {
    # Read the persisted value outside build.sh, without an environment override.
    bash "$control_dir/build.sh" ccache-prepare
    test "$("$cache" --get-config max_size)" = 0
}
prepare_and_check_limit
compile() { (cd "$RUNNER_TEMP/zwrt-source"; "$cache" tools/gcc -c test.c -o test.o); }
counter() { "$cache" --print-stats | awk -v key="$1" '$1==key {print $2; found=1} END {if(!found)print 0}'; }
hits() { echo $(( $(counter direct_cache_hit) + $(counter preprocessed_cache_hit) )); }
sleep 1
compile
test "$(counter cache_miss)" -ge 1
first=$(sha256sum "$RUNNER_TEMP/zwrt-source/test.o" | cut -d ' ' -f 1)
# Move the cache to a separate device build root; change only compiler mtime.
mkdir -p "$case_root/star"
cp -a "$RUNNER_TEMP/zwrt-source" "$case_root/star/zwrt-source"
export RUNNER_TEMP="$case_root/star"
export CCACHE_DIR="$RUNNER_TEMP/zwrt-source/.ccache" CCACHE_BASEDIR="$RUNNER_TEMP/zwrt-source"
touch -t 200001010000 "$RUNNER_TEMP/zwrt-source/tools/gcc"
# Simulate a shared cache saved before the local limit was removed.
"$cache" --max-size 15G
test "$("$cache" --get-config max_size)" != 0
prepare_and_check_limit
compile
test "$(hits)" -ge 1
test "$(counter cache_miss)" -eq 0
test "$(sha256sum "$RUNNER_TEMP/zwrt-source/test.o" | cut -d ' ' -f 1)" = "$first"
# A changed device header must invalidate the cached result, even at the same mtime.
cp -p "$RUNNER_TEMP/zwrt-source/value.h" "$case_root/header-time"
printf '#define VALUE 2\n' > "$RUNNER_TEMP/zwrt-source/value.h"
touch -r "$case_root/header-time" "$RUNNER_TEMP/zwrt-source/value.h"
compile
test "$(counter cache_miss)" -ge 1
test "$(sha256sum "$RUNNER_TEMP/zwrt-source/test.o" | cut -d ' ' -f 1)" != "$first"
bash "$control_dir/build.sh" cache-stats
grep -q 'SR1010 ccache statistics' "$GITHUB_STEP_SUMMARY"
test -s "$GITHUB_WORKSPACE/build-record/ccache-counters.txt"
printf 'SHARED_CACHE_REUSE_PASSED: separate roots hit; compiler mtime ignored; changed header recompiled.\n'
