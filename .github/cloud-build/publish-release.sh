#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_REF:-}" == refs/heads/master ]] || { echo 'Publish only from master.' >&2; exit 1; }
[[ "${SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ && "${RELEASE_TARGET:-}" =~ ^[0-9a-f]{40}$ ]] || { echo 'Invalid release/source revision.' >&2; exit 1; }
cd "${GITHUB_WORKSPACE:?}"
node .github/cloud-build/build-config.mjs prepare-release
(cd firmware && sha256sum --check SHA256SUMS)
shopt -s nullglob
images=(firmware/*sysupgrade.bin)
[[ ${#images[@]} -eq 1 ]] || { echo 'Expected one SR1010 Max sysupgrade image.' >&2; exit 1; }
tag=sr1010-max-next
title="SR1010 Max next $(TZ=Asia/Shanghai date '+%Y-%m-%d %H:%M')"
notes=build-record/release-notes.md
{
    printf '# SR1010 Max / 星云 MAX — next 滚动构建\n\n'
    printf -- '- 来源：`fxfall/ZWRT` 的 `next` 分支，提交 `%s`。\n' "$SOURCE_SHA"
    printf -- '- 固定发布入口；新构建完整校验通过后覆盖上一版，旧构建失败不会触发发布。\n'
    printf -- '- SHA256、机型、镜像结构、分区大小及软件包一致性离线检查已通过。\n'
    printf -- '- 此为 next 开发分支构建，尚未验证设备启动、Prism 运行或 NPU 命中。\n'
    printf -- '- 选包与更新仓库见 `selection.json`、`build-provenance.json`；完整记录见压缩包。\n'
    printf -- '- 不包含以前的本地 Prism 分流定制或实验性 NPU 运行补丁。\n'
    printf -- '- 构建日志：https://github.com/%s/actions/runs/%s\n' "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID"
} > "$notes"
tar -czf sr1010-max-build-record.tar.gz -C build-record .
repo="${GITHUB_REPOSITORY:?}"
update_image=$(node -p 'JSON.parse(require("fs").readFileSync("firmware/update-manifest.json","utf8")).image')
if gh api "repos/$repo/releases/tags/$tag" > build-record/release-before.json; then
    # Keep the preceding revision alias until the new upload and all digests pass.
    gh release upload "$tag" "firmware/$update_image" --clobber --repo "$repo"
    assets=(sr1010-max-build-record.tar.gz)
    for asset in firmware/*; do
        [[ "$asset" == "firmware/$update_image" ]] || assets+=("$asset")
    done
    gh release upload "$tag" "${assets[@]}" --clobber --repo "$repo"
else
    gh release create "$tag" firmware/* sr1010-max-build-record.tar.gz \
        --repo "$repo" --target "$RELEASE_TARGET" --title "$title" \
        --notes-file "$notes" --draft --latest=false
fi
gh api "repos/$repo/releases/tags/$tag" > build-record/github-release.json
# This creates a deletion plan only after every current asset has its expected
# size and GitHub SHA256 digest. A failed upload cannot prune the previous alias.
node .github/cloud-build/release-policy.mjs verify
while IFS= read -r asset_id; do
    [[ "$asset_id" =~ ^[1-9][0-9]*$ ]] || { echo 'Invalid obsolete asset ID.' >&2; exit 1; }
    gh api --method DELETE "repos/$repo/releases/assets/$asset_id"
done < build-record/obsolete-release-assets.txt
gh release edit "$tag" --repo "$repo" --title "$title" --notes-file "$notes" --draft=false --latest=true
gh api --method PATCH "repos/$repo/git/refs/tags/$tag" -f sha="$RELEASE_TARGET" -F force=true > /dev/null
# Migrate any releases from the earlier unique-run naming scheme, after the
# rolling release is published. No other releases or Actions logs are removed.
gh api --paginate --slurp "repos/$repo/releases?per_page=100" > build-record/releases.json
node .github/cloud-build/release-policy.mjs legacy-tags
while IFS= read -r old_tag; do
    [[ "$old_tag" =~ ^sr1010-max-next-[0-9]+-[0-9]+$ ]] || { echo 'Invalid obsolete release tag.' >&2; exit 1; }
    gh release delete "$old_tag" --repo "$repo" --yes --cleanup-tag
done < build-record/obsolete-release-tags.txt
printf '### Rolling release published\n\n[Download the current verified build](https://github.com/%s/releases/tag/%s)\n' "$repo" "$tag" >> "$GITHUB_STEP_SUMMARY"
