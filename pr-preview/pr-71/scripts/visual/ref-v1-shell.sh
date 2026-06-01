#!/usr/bin/env bash
# Capture v1 SHELL surfaces (taskbar, desktop, Start menu, a sample dialog, a
# sample context-menu) into scripts/visual/ref-v1-shell/ — the parity targets the
# shell-parity tool diffs against. Companion to ref-v1.sh (app windows) and
# ref-v1-chrome.sh (taskbar + Start menu only); this covers the full shell chrome
# set. Reuses the worktree + no-store-serve mechanism. READ-ONLY on v1 — it only
# checks out a ref into a throwaway worktree and screenshots it.
#
#   scripts/visual/ref-v1-shell.sh [REF]   (default REF: origin/main)
set -euo pipefail
REF="${1:-origin/main}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DIR="$ROOT/scripts/visual"
OUT="$DIR/ref-v1-shell"
PORT=8097
WT="$ROOT/.git/ref-v1-shell-wt"

cd "$DIR"
[ -d node_modules ] || bun install
bunx playwright install chromium >/dev/null 2>&1 || true
rm -rf "$OUT"; mkdir -p "$OUT"

cleanup() {
  [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null || true
  git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
}
trap cleanup EXIT

echo "→ ref-v1-shell: checkout $REF into a worktree + serve on :$PORT"
git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
git -C "$ROOT" worktree add -f --detach "$WT" "$REF" >/dev/null
( cd "$WT" && exec python3 dev-server.py "$PORT" ) >/dev/null 2>&1 &
SRV=$!

for _ in $(seq 1 80); do
  curl -sf "http://localhost:$PORT/index.html" >/dev/null && break
  sleep 0.1
done

echo "→ ref-v1-shell: shooting v1 shell surfaces → $OUT"
bun shoot-shell.mjs --url "http://localhost:$PORT" --out "$OUT"
echo "v1 shell reference shots ready → $OUT (the shell-parity target)"
