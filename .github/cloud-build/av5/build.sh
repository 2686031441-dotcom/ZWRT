#!/usr/bin/env bash
set -euo pipefail
export LANG=C.UTF-8 LC_ALL=C
control_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_dir="${RUNNER_TEMP:?}/zwrt-source"
record_dir="${GITHUB_WORKSPACE:?}/build-record"
mkdir -p "$record_dir"
cache_binary() {
    if [[ -x "$source_dir/staging_dir/host/bin/ccache" ]]; then
        printf '%s\n' "$source_dir/staging_dir/host/bin/ccache"
    else
        command -v ccache
    fi
}
cache_environment() {
    export CCACHE_DIR="$source_dir/.ccache"
    export CCACHE_BASEDIR="$source_dir"
    export CCACHE_COMPILERCHECK=content
    export CCACHE_SLOPPINESS=
    export CCACHE_MAXSIZE="${CCACHE_MAXSIZE:-15G}"
}
case "${1:-}" in
environment|source|diagnostics)
    # Reuse existing read-only/generic phases; never invoke the SR1010 sync script.
    bash "$control_dir/../build.sh" "$1"
    ;;
configure)
    cd "$source_dir"
    ./scripts/feeds update -a 2>&1 | tee "$record_dir/feeds-update.log"
    ./scripts/feeds install -a 2>&1 | tee "$record_dir/feeds-install.log"
    node "$control_dir/build-config.mjs" verify-feeds
    mkdir -p files/etc/config files/etc/uci-defaults
    cp "$record_dir/fwupdate.config" files/etc/config/fwupdate
    install -m 0755 "$record_dir/fwupdate-migration.sh" files/etc/uci-defaults/99-av5-fwupdate-model
    grep -q 'device_match: s.device_match' package/utils/fwupdate/files/fwupdate.uc
    cp "$record_dir/config.seed" .config
    make defconfig 2>&1 | tee "$record_dir/defconfig.log"
    cp .config "$record_dir/full.config"
    ./scripts/diffconfig.sh > "$record_dir/diffconfig.txt"
    node "$control_dir/build-config.mjs" verify-config
    git diff --exit-code > "$record_dir/tracked-source.diff"
    ;;
download|compile)
    cd "$source_dir"
    revision=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_WORKSPACE+"/build-record/selection.json","utf8")).revision')
    jobs=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_WORKSPACE+"/build-record/selection.json","utf8")).parallel_jobs')
    # Upstream fwtool metadata uses REVISION; installed release uses VERSION_CODE.
    # Keep both identical without editing any tracked upstream source files.
    if [[ "$1" == download ]]; then
        make download -j8 V=s REVISION="$revision" 2>&1 | tee "$record_dir/download.log"
    else
        enabled=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_WORKSPACE+"/build-record/selection.json","utf8")).ccache === true')
        if [[ "$enabled" == true ]]; then
            cache_environment
            mkdir -p "$CCACHE_DIR"
            "$(cache_binary)" --max-size "$CCACHE_MAXSIZE"
            "$(cache_binary)" --zero-stats
        fi
        make -j"$jobs" V=s REVISION="$revision" 2>&1 | tee "$record_dir/compile.log"
    fi
    ;;
cache-stats)
    cache_environment
    if [[ ! -d "$CCACHE_DIR" ]]; then
        printf 'ccache directory was not created before this job stopped.\n' > "$record_dir/ccache-stats.txt"
    else
        binary=$(cache_binary)
        {
            "$binary" --version
            "$binary" --show-stats --verbose
        } | tee "$record_dir/ccache-stats.txt"
        "$binary" --print-stats > "$record_dir/ccache-counters.txt"
    fi
    if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
        {
            printf '### AV5 ccache statistics\n\n```text\n'
            cat "$record_dir/ccache-stats.txt"
            printf '\n```\n'
        } >> "$GITHUB_STEP_SUMMARY"
    fi
    ;;
collect)
    cd "$source_dir"
    git diff --exit-code > "$record_dir/tracked-source.diff"
    node "$control_dir/build-config.mjs" verify-images 2>&1 | tee "$record_dir/verify-images.log"
    printf '### AV5 Lite outputs verified\n\nOffline validation only; no router was connected or flashed.\n' >> "$GITHUB_STEP_SUMMARY"
    ;;
*) echo 'Expected environment/source/configure/download/compile/cache-stats/collect/diagnostics.' >&2; exit 2 ;;
esac
