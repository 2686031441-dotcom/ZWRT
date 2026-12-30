#!/usr/bin/env bash
set -euo pipefail
export LANG=C.UTF-8 LC_ALL=C
control_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_dir="${RUNNER_TEMP:?}/zwrt-source"
record_dir="${GITHUB_WORKSPACE:?}/build-record"
firmware_dir="$GITHUB_WORKSPACE/firmware"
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
    # 0 disables local eviction by size. prepare_cache also resets restored configs.
    export CCACHE_MAXSIZE=0
}
prepare_cache() {
    cache_environment
    mkdir -p "$CCACHE_DIR"
    "$(cache_binary)" --max-size "$CCACHE_MAXSIZE"
    "$(cache_binary)" --zero-stats
    "$(cache_binary)" --show-config > "$record_dir/ccache-config.txt"
}
check_space() {
    df -h "$RUNNER_TEMP" | tee -a "$record_dir/disk-space.txt"
    available=$(df -Pk "$RUNNER_TEMP" | awk 'NR==2 {print $4}')
    [[ "$available" -ge $((35 * 1024 * 1024)) ]] || {
        echo 'Less than 35 GiB free on the runner; stop before exhausting its disk.' >&2
        return 1
    }
}
case "${1:-}" in
environment)
    [[ "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || { echo 'This cleanup is only for GitHub-hosted runners.' >&2; exit 1; }
    df -h "$RUNNER_TEMP" | tee "$record_dir/disk-space.txt"
    # Only unused, well-known preinstalled SDKs on the disposable runner are removed.
    sudo rm -rf -- /usr/local/lib/android /usr/share/dotnet /opt/ghc /opt/az /usr/local/share/powershell /usr/share/swift /opt/hostedtoolcache/CodeQL
    sudo docker image prune --all --force || true
    sudo apt-get update
    sudo apt-get install -y --no-install-recommends \
        ack antlr3 asciidoc autoconf automake autopoint binutils bison build-essential \
        bzip2 ca-certificates ccache clang cmake cpio curl device-tree-compiler ecj fastjar \
        flex gawk gettext gcc-multilib g++-multilib git libgnutls28-dev gperf \
        help2man intltool lib32gcc-s1 libc6-dev-i386 libelf-dev libglib2.0-dev libgmp-dev \
        libltdl-dev libmpc-dev libmpfr-dev libncurses-dev libpython3-dev libreadline-dev \
        libssl-dev libtool libyaml-dev lld llvm lrzsz mkisofs msmtp ninja-build \
        p7zip p7zip-full patch pkgconf python3 python3-pip python3-ply python3-docutils \
        python3-pyelftools qemu-utils re2c rsync scons squashfs-tools subversion swig \
        texinfo uglifyjs upx-ucl unzip wget xmlto xxd zlib1g-dev zstd
    sudo apt-get clean
    check_space
    ;;
source)
    [[ "${SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid official commit SHA.' >&2; exit 1; }
    [[ ! -e "$source_dir" ]] || { echo 'Source directory already exists.' >&2; exit 1; }
    git init "$source_dir"
    git -C "$source_dir" remote add origin https://github.com/fxfall/ZWRT.git
    # fwupdate compares the rNNNNN revision count; a shallow r0 build cannot track updates.
    git -C "$source_dir" fetch --no-tags origin "$SOURCE_SHA"
    git -C "$source_dir" checkout --detach FETCH_HEAD
    [[ "$(git -C "$source_dir" rev-parse --is-shallow-repository)" == false ]]
    [[ "$(git -C "$source_dir" rev-parse HEAD)" == "$SOURCE_SHA" ]]
    cp "$source_dir/feeds.conf.default" "$record_dir/feeds.conf.default"
    node "$control_dir/build-config.mjs" feed-locks
    ;;
configure)
    cd "$source_dir"
    ./scripts/feeds update -a 2>&1 | tee "$record_dir/feeds-update.log"
    ./scripts/feeds install -a 2>&1 | tee "$record_dir/feeds-install.log"
    node "$control_dir/build-config.mjs" verify-feeds
    if [[ -f "$record_dir/fwupdate.config" ]]; then
        mkdir -p files/etc/config
        cp "$record_dir/fwupdate.config" files/etc/config/fwupdate
    fi
    cp "$record_dir/config.seed" .config
    make defconfig 2>&1 | tee "$record_dir/defconfig.log"
    cp .config "$record_dir/full.config"
    ./scripts/diffconfig.sh > "$record_dir/diffconfig.txt"
    node "$control_dir/build-config.mjs" verify-config
    git diff --exit-code > "$record_dir/tracked-source.diff"
    check_space
    ;;
download)
    cd "$source_dir"
    make download -j8 V=s 2>&1 | tee "$record_dir/download.log"
    ;;
compile)
    cd "$source_dir"
    jobs=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_WORKSPACE+"/build-record/selection.json","utf8")).parallel_jobs')
    enabled=$(node -p 'JSON.parse(require("fs").readFileSync(process.env.GITHUB_WORKSPACE+"/build-record/selection.json","utf8")).ccache === true')
    if [[ "$enabled" == true ]]; then prepare_cache; fi
    make -j"$jobs" V=s 2>&1 | tee "$record_dir/compile.log"
    ;;
ccache-prepare)
    prepare_cache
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
        "$binary" --show-config > "$record_dir/ccache-config.txt"
    fi
    if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
        {
            printf '### SR1010 ccache statistics\n\n\140\140\140text\n'
            cat "$record_dir/ccache-stats.txt"
            printf '\n\140\140\140\n'
        } >> "$GITHUB_STEP_SUMMARY"
    fi
    ;;
collect)
    cd "$source_dir"
    git diff --exit-code > "$record_dir/tracked-source.diff"
    node "$control_dir/build-config.mjs" verify-images 2>&1 | tee "$record_dir/verify-images.log"
    printf '### Firmware verified\n\nSR1010 Max firmware and build records are available under Artifacts.\n\nThis verifies build outputs; it is not a device boot or network test.\n' >> "$GITHUB_STEP_SUMMARY"
    ;;
diagnostics)
    date -u '+%Y-%m-%dT%H:%M:%SZ' > "$record_dir/finished-at.txt"
    df -h "$RUNNER_TEMP" >> "$record_dir/disk-space.txt"
    free -h > "$record_dir/memory.txt"
    uname -a > "$record_dir/runner.txt"
    if [[ -d "$source_dir/.git" ]]; then
        git -C "$source_dir" rev-parse HEAD > "$record_dir/source-commit.txt"
        git -C "$source_dir" status --porcelain --untracked-files=no > "$record_dir/source-status.txt"
        [[ ! -f "$source_dir/.config" ]] || cp "$source_dir/.config" "$record_dir/full.config"
    fi
    if [[ -d "$source_dir/logs" ]]; then
        tar -czf "$record_dir/package-logs.tar.gz" -C "$source_dir" logs
    fi
    ;;
*) echo 'Expected environment/source/configure/download/compile/ccache-prepare/cache-stats/collect/diagnostics.' >&2; exit 2 ;;
esac
