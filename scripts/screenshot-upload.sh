#!/usr/bin/env bash
# Upload screenshot(s) to the public `pc-screenshots` R2 bucket and print the
# public URL(s) — ONE per line, nothing else. See the screenshot rule in CLAUDE.md.
#
#   scripts/screenshot-upload.sh shot.png              # → https://pub-<hash>.r2.dev/<key>
#   scripts/screenshot-upload.sh before.png after.png  # → one URL per line
#
# This prints the URL ONLY — not Markdown. In the PR body, LINK to each URL —
# `[screenshot](<url>)` on its own line — do NOT try to embed it as an image.
# Inline images do not survive an agent write to GitHub: the write path strips
# the `!` from `![](url)` and neutralises `<img>` (a deliberate anti-exfiltration
# guardrail, not a bug). A labelled plain link is the one form that passes
# through. For before/after:
#
#     **Before:** [screenshot](<url-a>)
#
#     **After:** [screenshot](<url-b>)
#
# The pr-body-check CI gate (js/system/lint-pr-body.mjs) fails the PR if a
# screenshot reference comes out broken (empty-label link, HTML, or fenced).
# NOTHING is committed to the repo.
#
# Objects are content-addressed (sha256 of the bytes) so re-uploading the same
# image is idempotent and never duplicates.
#
# Auth (either works; both come from R2's "Manage R2 API Tokens" flow, scoped
# to the `pc-screenshots` bucket only — NEVER a GitHub credential, and not an
# account-wide token):
#   R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY — the S3 keys shown next to the
#     token value (preferred if set; no verify round-trip), or
#   CLOUDFLARE_API_TOKEN — the token value itself; the S3 creds are derived
#     from it (see below).
#
# Uploads go through R2's S3 endpoint (curl --aws-sigv4), NOT wrangler:
# `wrangler r2 object put` drives the account-level REST API, which a
# bucket-scoped R2 token is not authorized for (403 code 10000 "Authentication
# error" even though the token verifies as active). Bucket-scoped tokens only
# authorize the S3 endpoint, whose credentials derive from the token itself
# (documented R2 derivation): access key id = the token's id, secret access
# key = SHA-256 hex of the token value.
set -euo pipefail

BUCKET="${R2_SCREENSHOTS_BUCKET:-pc-screenshots}"
PUBLIC_BASE="${R2_SCREENSHOTS_PUBLIC_BASE:-https://pub-a6b0cc090f6d4fccab5bd1f6ebfd59d8.r2.dev}"
ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-ec6b5e4bde396067f6d7982330fc9252}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --) shift; break ;;
    -*) echo "error: unknown option: $1" >&2; exit 2 ;;
    *) break ;;
  esac
done

if [ "$#" -eq 0 ]; then
  echo "usage: scripts/screenshot-upload.sh <image> [image …]" >&2
  exit 2
fi

if [ -n "${R2_ACCESS_KEY_ID:-}" ] && [ -n "${R2_SECRET_ACCESS_KEY:-}" ]; then
  # Explicit S3 keys (the R2 token screen shows them next to the token value;
  # same convention as the CI rclone uploads). Skips the derivation below.
  KEYID="$R2_ACCESS_KEY_ID"
  SECRET="$R2_SECRET_ACCESS_KEY"
elif [ -n "${CLOUDFLARE_API_TOKEN:-}" ]; then
  # Derive the S3 credentials from the R2 API token (see header comment).
  SECRET="$(printf %s "$CLOUDFLARE_API_TOKEN" | sha256sum | cut -d' ' -f1)"
  KEYID="$(curl -sf "https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/tokens/verify" \
    -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
    | sed -n 's/.*"id":"\([0-9a-f]\{32\}\)".*/\1/p')"
  if [ -z "$KEYID" ]; then
    echo "error: could not verify CLOUDFLARE_API_TOKEN against account ${ACCOUNT_ID}" >&2
    echo "       (token invalid/expired, or wrong account — set CLOUDFLARE_ACCOUNT_ID)" >&2
    exit 1
  fi
else
  echo "error: no R2 credentials — set R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY," >&2
  echo "       or CLOUDFLARE_API_TOKEN (an R2 API token scoped to the" >&2
  echo "       pc-screenshots bucket; see the screenshot rule in CLAUDE.md)." >&2
  echo "       Falling back to SendUserFile only; never commit shots." >&2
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

urls=()
for img in "$@"; do
  [ -f "$img" ] || { echo "error: no such file: $img" >&2; exit 1; }
  ext="${img##*.}"
  key="$(sha256sum "$img" | cut -c1-32).${ext,,}"
  echo "uploading ${img} → ${BUCKET}/${key}" >&2
  curl -sf --aws-sigv4 "aws:amz:auto:s3" --user "${KEYID}:${SECRET}" \
    -X PUT "https://${ACCOUNT_ID}.r2.cloudflarestorage.com/${BUCKET}/${key}" \
    -H "Content-Type: $(content_type "$img")" \
    --data-binary @"$img" >&2
  urls+=("${PUBLIC_BASE%/}/${key}")
done

# Print the public URL(s) — one per line, nothing else. In the PR body, wrap
# each in a labelled Markdown link `[screenshot](url)` (image embeds get
# stripped by the GitHub write path — see the header + CLAUDE.md).
for url in "${urls[@]}"; do printf '%s\n' "$url"; done
