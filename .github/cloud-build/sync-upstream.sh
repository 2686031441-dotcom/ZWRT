#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_REF:-}" == refs/heads/next ]] || { echo 'Run this workflow from next.' >&2; exit 1; }
origin_head=$(git ls-remote --symref origin HEAD)
if ! grep -qxF $'ref: refs/heads/next\tHEAD' <<< "$origin_head"; then
    echo 'The fork default branch must be next before syncing.' >&2
    exit 1
fi
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
# Keep the shared control branch and AV5 channel untouched. Checkout v7 fetches
# all origin branches (fetch-depth: 0). Only fast-forward our dedicated snapshot.
if git show-ref --verify --quiet refs/remotes/origin/sr1010-master; then
    git checkout --detach refs/remotes/origin/sr1010-master
fi
# Preserve the destination's controls, not later changes on next (e.g. AV5).
# Only the first sync seeds them from next. The build job reads its own github.sha.
before=$(git rev-parse HEAD)
git fetch --no-tags https://github.com/fxfall/ZWRT.git refs/heads/master
source_sha=$(git rev-parse FETCH_HEAD)
[[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]
# Import the official source snapshot as one normal commit. Keep our controls:
# GITHUB_TOKEN cannot import upstream workflow changes or their commit history.
git read-tree --reset -u "$source_sha"
git restore --source="$before" --staged --worktree -- .github/workflows .github/cloud-build
git diff --cached --exit-code -- .github/workflows
if ! git diff --cached --quiet; then
    git commit -m "Sync fxfall/ZWRT master source at $source_sha (build controls retained)"
fi
# A normal push rejects divergent snapshot changes; no force/reset on GitHub.
git push origin HEAD:refs/heads/sr1010-master
printf 'source_sha=%s\n' "$source_sha" >> "$GITHUB_OUTPUT"
printf 'repository_sha=%s\n' "$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"
printf '### Source revision\n\n- Official source: `fxfall/ZWRT` branch `master` at `%s`\n- Official source snapshot synchronized to fork `sr1010-master`; repository build controls retained.\n- Firmware compiles the exact official commit, with no previous local runtime patches.\n' "$source_sha" >> "$GITHUB_STEP_SUMMARY"
