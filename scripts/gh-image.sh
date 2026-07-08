#!/usr/bin/env bash
# Upload screenshot(s) to GitHub's user-attachments store and print the
# ready-to-paste markdown reference(s). Thin wrapper around the
# drogers0/gh-image `gh` CLI extension — see the screenshot rule in CLAUDE.md.
#
#   scripts/gh-image.sh shot.png                 # single
#   scripts/gh-image.sh before.png after.png     # multiple
#
# The printed `![](https://github.com/user-attachments/assets/<uuid>)` renders
# inline for any signed-in `pc` member (visibility inherits from the repo), so
# paste it straight into the PR body. NOTHING is committed to the repo.
#
# Auth: `gh image` uses a GitHub *web session*, not the API token.
#   - Locally  → your browser `user_session` cookie, picked up automatically.
#   - Cloud/CI → `GH_SESSION_TOKEN` must be set in the environment.
# The `gh` CLI must be on PATH either way.
set -euo pipefail

REPO="${GH_IMAGE_REPO:-codebutler/pc}"

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/gh-image.sh <image> [image …]" >&2
  exit 2
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "error: the 'gh' CLI is not installed / not on PATH." >&2
  echo "       Install it in this environment, or run from a machine that has it." >&2
  exit 1
fi

# Ensure the extension is present (idempotent; cheap when already installed).
if ! gh extension list 2>/dev/null | grep -q 'drogers0/gh-image'; then
  echo "installing gh-image extension…" >&2
  gh extension install drogers0/gh-image >&2
fi

# One upload per file so a failure is attributable and the markdown lines up 1:1.
for img in "$@"; do
  if [ ! -f "$img" ]; then
    echo "error: no such file: $img" >&2
    exit 1
  fi
  gh image "$img" --repo "$REPO"
done
