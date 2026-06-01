#!/usr/bin/env bash
# Capture v1 CHROME surfaces (taskbar, Start menu) into scripts/visual/ref-v1/ —
# companion to ref-v1.sh (which captures app windows). APPENDS (no wipe), so run
# it after ref-v1.sh. Reuses the worktree+serve mechanism.
#
#   scripts/visual/ref-v1-chrome.sh [REF]   (default REF: origin/main)
set -euo pipefail
REF="${1:-origin/main}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DIR="$ROOT/scripts/visual"
OUT="$DIR/ref-v1"
PORT=8098
WT="$ROOT/.git/ref-v1-chrome-wt"

cd "$DIR"
[ -d node_modules ] || bun install
mkdir -p "$OUT"

cleanup() {
  [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null || true
  git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
}
trap cleanup EXIT

echo "→ ref-v1-chrome: checkout $REF into a worktree + serve on :$PORT"
git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
git -C "$ROOT" worktree add -f --detach "$WT" "$REF" >/dev/null
( cd "$WT" && exec python3 dev-server.py "$PORT" ) >/dev/null 2>&1 &
SRV=$!

for _ in $(seq 1 80); do
  curl -sf "http://localhost:$PORT/index.html" >/dev/null && break
  sleep 0.1
done

echo "→ ref-v1-chrome: shooting v1 chrome → $OUT"
bun shoot-chrome.mjs --url "http://localhost:$PORT" --out "$OUT"
echo "v1 chrome shots ready → $OUT"
