#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_REF:-}" == refs/heads/master ]] || { echo 'Run this workflow from master.' >&2; exit 1; }
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git fetch --no-tags https://github.com/fxfall/ZWRT.git next
source_sha=$(git rev-parse FETCH_HEAD)
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]
# A normal merge preserves our workflow files. Conflicts and push races stop the run.
git merge --no-edit "$source_sha"
git push origin HEAD:master
printf 'source_sha=%s\n' "$source_sha" >> "$GITHUB_OUTPUT"
printf 'repository_sha=%s\n' "$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"
printf '### Source revision\n\n- Official source: `fxfall/ZWRT` branch `next` at `%s`\n- No local patches are applied.\n' "$source_sha" >> "$GITHUB_STEP_SUMMARY"
