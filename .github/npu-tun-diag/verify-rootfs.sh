#!/usr/bin/env bash
set -euo pipefail
src="${RUNNER_TEMP:?}/zwrt-source"
record="${GITHUB_WORKSPACE:?}/build-record"
image="$src/bin/targets/zte/zx279133/immortalwrt-zte-zx279133-zte_zxslc-sr1010-max-squashfs-sysupgrade.bin"
tmp="$RUNNER_TEMP/tun-diag-image-check"
mkdir -p "$tmp"
mapfile -t roots < <(tar -tf "$image" | grep -E '^sysupgrade-[^/]+/root$')
[[ ${#roots[@]} == 1 ]]
tar -xOf "$image" "${roots[0]}" > "$tmp/root.squashfs"
unsquashfs -cat "$tmp/root.squashfs" usr/libexec/prism/prism-ctl > "$tmp/prism-ctl"
printf '%s  %s\n' '0a39de90ca0f61cb89ab973949ff75108708c1a8d6e9f2a8fa6800072c0197f6' "$tmp/prism-ctl" | sha256sum -c -
unsquashfs -cat "$tmp/root.squashfs" etc/zte/npu-tun-diagnostic.json > "$record/diagnostic-image-marker.json"
cmp "$record/diagnostic-image-marker.json" "$src/files/etc/zte/npu-tun-diagnostic.json"
unsquashfs -cat "$tmp/root.squashfs" usr/share/zte/npu-tun-diag-counters.json > "$record/route-mark-counter-map.json"
cmp "$record/route-mark-counter-map.json" "$src/files/usr/share/zte/npu-tun-diag-counters.json"
mapfile -t modules < <(unsquashfs -l "$tmp/root.squashfs" | grep -E '^squashfs-root/lib/modules/[^/]+/npu\.ko$')
[[ ${#modules[@]} == 1 ]]
unsquashfs -cat "$tmp/root.squashfs" "${modules[0]#squashfs-root/}" > "$record/diagnostic-npu.ko"
grep -aFq 'PRISM-TUN-DIAG-V1' "$record/diagnostic-npu.ko"
grep -aFq 'npu_tun_diag' "$record/diagnostic-npu.ko"
grep -aFq 'tun_diag' "$record/diagnostic-npu.ko"
grep -aFq 'route_mark=0x%x' "$record/diagnostic-npu.ko"
grep -aFq 'route_dport=%u' "$record/diagnostic-npu.ko"
readelf -h "$record/diagnostic-npu.ko" > "$record/diagnostic-npu-elf-header.txt"
grep -q 'AArch64' "$record/diagnostic-npu-elf-header.txt"
sha256sum "$record/diagnostic-npu.ko" "$record/diagnostic-image-marker.json" > "$record/diagnostic-image-files.sha256"
printf 'DIAGNOSTIC_IMAGE_CONTENTS_VERIFIED controller_unchanged=1 module_aarch64=1 diagnostic_cookie=1\n' | tee "$record/diagnostic-image-check.txt"
unsquashfs -cat "$tmp/root.squashfs" lib/upgrade/prism.sh > "$tmp/prism-upgrade.sh"
printf '%s  %s\n' 'd45d556e39d2309a57c211d14e8059e9835a59d9274e52aeb6b9433cec9881f5' "$tmp/prism-upgrade.sh" | sha256sum -c -
node "$GITHUB_WORKSPACE/.github/npu-tun-diag/complete-image.mjs"
