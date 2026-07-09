#!/usr/bin/env bash
# Upload screenshot(s) to the public `pc-screenshots` R2 bucket and print the
# ready-to-paste markdown reference(s). See the screenshot rule in CLAUDE.md.
#
#   scripts/screenshot-upload.sh shot.png                # single
#   scripts/screenshot-upload.sh before.png after.png    # multiple
#
# The printed `![](https://pub-<hash>.r2.dev/<key>)` renders inline in a GitHub
# PR (GitHub proxies the public image), so paste it straight into the PR body.
# NOTHING is committed to the repo.
#
# Thin wrapper over `wrangler r2 object put` (the repo's standard R2 tool).
# Objects are content-addressed (sha256 of the bytes) so re-uploading the same
# image is idempotent and never duplicates.
#
# Auth: a Cloudflare API token in CLOUDFLARE_API_TOKEN, minted from R2's
# "Manage R2 API Tokens" flow scoped to the `pc-screenshots` bucket only — NEVER
# a GitHub credential, and not the account-wide token. Optionally set
# CLOUDFLARE_ACCOUNT_ID if the token maps to more than one account.
set -euo pipefail

BUCKET="${R2_SCREENSHOTS_BUCKET:-pc-screenshots}"
PUBLIC_BASE="${R2_SCREENSHOTS_PUBLIC_BASE:-https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev}"

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/screenshot-upload.sh <image> [image …]" >&2
  exit 2
fi
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then
  echo "error: CLOUDFLARE_API_TOKEN is not set — needs a Cloudflare API token" >&2
  echo "       scoped to the pc-screenshots bucket (see the screenshot rule in" >&2
  echo "       CLAUDE.md). Falling back to SendUserFile only; never commit shots." >&2
  exit 1
fi

content_type() {
  case "${1,,}" in
    *.png) echo image/png ;;
    *.webp) echo image/webp ;;
    *.jpg | *.jpeg) echo image/jpeg ;;
    *.gif) echo image/gif ;;
    *) echo application/octet-stream ;;
  esac
}

for img in "$@"; do
  [ -f "$img" ] || { echo "error: no such file: $img" >&2; exit 1; }
  ext="${img##*.}"
  key="$(sha256sum "$img" | cut -c1-32).${ext,,}"
  # --remote is MANDATORY: without it wrangler writes to the local sim and the
  # live URL 404s (see .claude/rules/disc-packages.md).
  bunx wrangler r2 object put "${BUCKET}/${key}" \
    --file "$img" --content-type "$(content_type "$img")" --remote >&2
  echo "![](${PUBLIC_BASE%/}/${key})"
done
