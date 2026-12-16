#!/usr/bin/env bash
set -euo pipefail
# The archived master keeps the old writer for reference, not for execution.
# A rolling clobber can partially replace a usable release before verification.
echo 'Automatic SR1010 Max Release updates are paused; use the verified Actions Artifacts.' >&2
exit 1
