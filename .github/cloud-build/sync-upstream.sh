#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_REF:-}" == refs/heads/master ]] || { echo 'Run this workflow from master.' >&2; exit 1; }
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
before=$(git rev-parse HEAD)
git fetch --no-tags https://github.com/fxfall/ZWRT.git next
source_sha=$(git rev-parse FETCH_HEAD)
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]
# Import the official source snapshot as one normal commit. Keep our controls:
# GITHUB_TOKEN cannot import upstream workflow changes or their commit history.
git read-tree --reset -u "$source_sha"
git restore --source="$before" --staged --worktree -- .github/workflows .github/cloud-build
git diff --cached --exit-code -- .github/workflows
if ! git diff --cached --quiet; then
    git commit -m "Sync fxfall/ZWRT next source at $source_sha (build controls retained)"
fi
# A normal push rejects concurrent default-branch changes; no force/reset on GitHub.
git push origin HEAD:master
printf 'source_sha=%s\n' "$source_sha" >> "$GITHUB_OUTPUT"
printf 'repository_sha=%s\n' "$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"
printf '### Source revision\n\n- Official source: `fxfall/ZWRT` branch `next` at `%s`\n- Official source snapshot synchronized; repository build controls retained.\n- Firmware compiles the exact official commit, with no previous local runtime patches.\n' "$source_sha" >> "$GITHUB_STEP_SUMMARY"
