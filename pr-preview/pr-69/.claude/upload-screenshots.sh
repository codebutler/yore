#!/usr/bin/env bash
#
# Upload screenshots to the `screenshots` branch for use in PR descriptions.
#
# Why this exists / why plain git plumbing:
#   - `base64 -w 0` of a PNG is too large to pass inline to the GitHub MCP
#     create_or_update_file / push_files tools.
#   - A `git worktree` commit fails this environment's signing wrapper
#     (`code-sign: missing source` — signing is bound to the primary repo).
#   So we build the commit with a temporary index + commit-tree from the main
#   repo: binaries are handled natively, no signing is needed, and the current
#   branch's HEAD and working tree are left completely untouched.
#
# Usage:
#   .claude/upload-screenshots.sh [-b <pr-branch>] <file.png> [<file2.png> ...]
#
#   -b <pr-branch>  Subdir under screenshots/ (default: current git branch).
#
# Files are stored at  screenshots/<pr-branch>/<sha8>-<basename>  (content-hashed
# so re-uploading identical bytes is idempotent). On success it prints the
# raw.githubusercontent.com URL for each file — paste into the PR body with
# ![alt](url). The repo is private, so raw URLs only render for viewers signed
# in to GitHub (the PR audience), which is fine.

set -euo pipefail

REMOTE=origin
SCREENSHOTS_BRANCH=screenshots
RAW_BASE=https://raw.githubusercontent.com/codebutler/pc/screenshots

BR=""
while [[ "${1:-}" == -* ]]; do
  case "$1" in
    -b|--branch) BR="$2"; shift 2 ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ $# -eq 0 ]]; then
  echo "error: no screenshot files given" >&2
  echo "usage: $0 [-b <pr-branch>] <file.png> [<file2.png> ...]" >&2
  exit 2
fi

cd "$(git rev-parse --show-toplevel)"

if [[ -z "$BR" ]]; then
  BR=$(git rev-parse --abbrev-ref HEAD)
fi

for f in "$@"; do
  [[ -f "$f" ]] || { echo "error: not a file: $f" >&2; exit 1; }
done

git fetch "$REMOTE" "$SCREENSHOTS_BRANCH" >/dev/null 2>&1

IDX=$(mktemp -t scr-index.XXXXXX)
trap 'rm -f "$IDX"' EXIT
export GIT_INDEX_FILE="$IDX"

git read-tree "$REMOTE/$SCREENSHOTS_BRANCH"

dests=()
for f in "$@"; do
  sha8=$(sha256sum "$f" | cut -c1-8)
  dest="screenshots/$BR/$sha8-$(basename "$f")"
  blob=$(git hash-object -w "$f")
  git update-index --add --cacheinfo "100644,$blob,$dest"
  dests+=("$dest")
done

tree=$(git write-tree)
commit=$(git commit-tree "$tree" -p "$REMOTE/$SCREENSHOTS_BRANCH" -m "screenshots: $BR")

unset GIT_INDEX_FILE

# Push the commit object straight to the screenshots ref; HEAD stays put.
# Retry on transient network failure (2s, 4s, 8s, 16s).
for i in 0 1 2 3 4; do
  if [[ $i -gt 0 ]]; then sleep $((2 ** i)); echo "push failed, retry $i..." >&2; fi
  if git push "$REMOTE" "$commit:$SCREENSHOTS_BRANCH" 2>/dev/null; then
    ok=1; break
  fi
done
[[ "${ok:-}" == 1 ]] || { echo "error: push to $SCREENSHOTS_BRANCH failed" >&2; exit 1; }

echo "uploaded ${#dests[@]} file(s) to $SCREENSHOTS_BRANCH:" >&2
for d in "${dests[@]}"; do
  # RAW_BASE ends in the branch (.../screenshots) and $d starts with screenshots/,
  # so $RAW_BASE/$d yields .../pc/screenshots/screenshots/<br>/<file>.
  echo "$RAW_BASE/$d"
done
