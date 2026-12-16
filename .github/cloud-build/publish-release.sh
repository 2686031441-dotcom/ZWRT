#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_REF:-}" == refs/heads/master ]] || { echo 'Publish only from master.' >&2; exit 1; }
[[ "${SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ && "${RELEASE_TARGET:-}" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release/source revision.' >&2; exit 1; }
cd "${GITHUB_WORKSPACE:?}"
node .github/cloud-build/build-config.mjs prepare-release
# Verify the collected files immediately before publication.
node -e 'const fs=require("fs"); const r=JSON.parse(fs.readFileSync("firmware/image-verification.json","utf8")); if(r.passed!==true || r.source_commit!==process.env.SOURCE_SHA || r.device!=="zte_zxslc-sr1010-max") process.exit(1)'
(cd firmware && sha256sum --check SHA256SUMS)
shopt -s nullglob
images=(firmware/*sysupgrade.bin)
[[ ${#images[@]} -eq 1 ]] || { echo 'Expected one SR1010 Max sysupgrade image.' >&2; exit 1; }
tag="sr1010-max-next-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
title="SR1010 Max next $(TZ=Asia/Shanghai date '+%Y-%m-%d %H:%M')"
notes=build-record/release-notes.md
{
    printf '# SR1010 Max / 星云 MAX\n\n'
    printf -- '- 来源：`fxfall/ZWRT` 的 `next` 分支，提交 `%s`。\n' "$SOURCE_SHA"
    printf -- '- 编译选项：见 `selection.json`；完整配置、manifest、feeds 和日志见构建记录压缩包。\n'
    printf -- '- SHA256、机型、镜像结构、分区大小及软件包一致性离线检查已通过。\n'
    printf -- '- 此为 next 开发分支构建，尚未验证设备启动、Prism 运行或 NPU 命中。\n'
    printf -- '- 本地 Prism 定制规则与实验性 NPU 补丁不包含在此官方源码构建中。\n'
    printf -- '- 构建日志：https://github.com/%s/actions/runs/%s\n' "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID"
} > "$notes"
tar -czf sr1010-max-build-record.tar.gz -C build-record .
gh release create "$tag" firmware/* sr1010-max-build-record.tar.gz \
    --repo "${GITHUB_REPOSITORY:?}" --target "$RELEASE_TARGET" \
    --title "$title" --notes-file "$notes" --draft --latest=false
# The official updater requires the GitHub-provided digest, not only a checksum attachment.
gh api "repos/$GITHUB_REPOSITORY/releases/tags/$tag" > build-record/github-release.json
node -e 'const fs=require("fs"); const m=JSON.parse(fs.readFileSync("firmware/update-manifest.json","utf8")); const r=JSON.parse(fs.readFileSync("build-record/github-release.json","utf8")); const a=r.assets.find(a=>a.name===m.image); if(!a || a.digest!=="sha256:"+m.sha256 || a.size!==m.bytes) throw Error("GitHub update asset/digest mismatch")'
gh release edit "$tag" --repo "$GITHUB_REPOSITORY" --draft=false --latest=true
printf '### Release published\n\n[Download verified build files](https://github.com/%s/releases/tag/%s)\n' "$GITHUB_REPOSITORY" "$tag" >> "$GITHUB_STEP_SUMMARY"
