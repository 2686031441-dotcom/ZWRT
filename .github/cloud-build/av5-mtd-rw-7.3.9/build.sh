#!/usr/bin/env bash
set -euo pipefail
export LANG=C.UTF-8 LC_ALL=C
control_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_dir="${RUNNER_TEMP:?}/zwrt-module-source"
record_dir="${GITHUB_WORKSPACE:?}/build-record"
output_dir="$GITHUB_WORKSPACE/module-output"
source_sha=18b484bb2ec1b400af708a9f6201edaf6560519f
expected_abi=6e9f98c8ca76ee6e4a86712745f46733
mkdir -p "$record_dir"
export CCACHE_DIR="$source_dir/.ccache"
export CCACHE_BASEDIR="$source_dir"
export CCACHE_COMPILERCHECK=content
export CCACHE_MAXSIZE=15G

run_make() {
    local label=$1
    shift
    make -j4 V=s REVISION=r38909+1-18b484bb2e "$@" 2>&1 | tee "$record_dir/$label.log"
}

kernel_dir() {
    find "$source_dir/build_dir" -type f -path '*/linux-7.3.9/.vermagic' -printf '%h\n'
}

check_abi() {
    local paths=()
    mapfile -t paths < <(kernel_dir)
    [[ ${#paths[@]} == 1 ]]
    [[ $(cat "${paths[0]}/.vermagic") == "$expected_abi" ]]
    cp "${paths[0]}/.vermagic" "$record_dir/kernel.vermagic"
    cp "${paths[0]}/.config" "$record_dir/kernel.config"
}

case "${1:-}" in
source)
    [[ ! -e "$source_dir" ]]
    git init "$source_dir"
    git -C "$source_dir" remote add origin https://github.com/fxfall/ZWRT.git
    git -C "$source_dir" fetch --depth=1 origin "$source_sha"
    git -C "$source_dir" checkout --detach FETCH_HEAD
    [[ $(git -C "$source_dir" rev-parse HEAD) == "$source_sha" ]]
    git -C "$source_dir" rev-parse HEAD > "$record_dir/source-commit.txt"
    ;;
configure)
    cd "$source_dir"
    ./scripts/feeds update -a 2>&1 | tee "$record_dir/feeds-update.log"
    ./scripts/feeds install -a 2>&1 | tee "$record_dir/feeds-install.log"
    python3 "$control_dir/verify.py" inputs "$source_dir" "$control_dir" "$record_dir"
    cp "$control_dir/original.config" .config
    sed -i 's/^# CONFIG_PACKAGE_kmod-mtd-rw is not set$/CONFIG_PACKAGE_kmod-mtd-rw=m/' .config
    grep -qx 'CONFIG_PACKAGE_kmod-mtd-rw=m' .config
    make defconfig 2>&1 | tee "$record_dir/defconfig.log"
    cp .config "$record_dir/full.config"
    python3 "$control_dir/verify.py" config "$source_dir" "$control_dir" "$record_dir"
    ;;
download)
    cd "$source_dir"
    run_make download download
    ;;
tools)
    cd "$source_dir"
    run_make tools tools/install
    ;;
toolchain)
    cd "$source_dir"
    run_make toolchain toolchain/install
    ;;
kernel)
    cd "$source_dir"
    run_make kernel-prepare target/linux/prepare
    check_abi
    run_make kernel target/linux/compile
    check_abi
    cp "$(kernel_dir)/Module.symvers" "$record_dir/Module.symvers"
    ;;
module)
    cd "$source_dir"
    check_abi
    run_make apk-host package/system/apk/host/compile
    openssl ecparam -name prime256v1 -genkey -noout -out private-key.pem
    chmod 600 private-key.pem
    openssl ec -in private-key.pem -pubout -out public-key.pem
    run_make mtd-rw package/feeds/packages/mtd-rw/compile
    check_abi
    git diff --exit-code > "$record_dir/tracked-source.diff"
    ;;
verify)
    cd "$source_dir"
    check_abi
    mkdir -p "$output_dir/keys"
    mapfile -t packages < <(find bin -type f -name 'kmod-mtd-rw-*.apk')
    mapfile -t modules < <(find build_dir -type f -name mtd-rw.ko -not -path '*/.pkgdir/*' -not -path '*/ipkg-*/*')
    [[ ${#packages[@]} == 1 ]]
    [[ ${#modules[@]} -ge 1 ]]
    cp "${packages[0]}" "$output_dir/"
    cp "${modules[0]}" "$output_dir/mtd-rw.ko"
    cp public-key.pem "$output_dir/keys/public-key.pem"
    staging_dir/host/bin/apk --keys-dir "$output_dir/keys" verify "${packages[0]}" | tee "$record_dir/package-signature.txt"
    staging_dir/host/bin/apk adbdump "${packages[0]}" > "$record_dir/package-metadata.txt"
    modinfo "$output_dir/mtd-rw.ko" > "$record_dir/module-info.txt"
    nm -u "$output_dir/mtd-rw.ko" > "$record_dir/module-imports.txt"
    python3 "$control_dir/verify.py" output "$source_dir" "$control_dir" "$record_dir" "$output_dir"
    cp "$record_dir/package-metadata.txt" "$record_dir/module-info.txt" "$output_dir/"
    (cd "$output_dir" && sha256sum -- *.apk *.ko keys/public-key.pem verification.json > SHA256SUMS.txt)
    (cd "$output_dir" && sha256sum -c SHA256SUMS.txt)
    ;;
*) echo 'Expected source/configure/download/tools/toolchain/kernel/module/verify' >&2; exit 2 ;;
esac
