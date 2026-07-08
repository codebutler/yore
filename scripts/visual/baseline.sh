#!/usr/bin/env bash
# One-rev baseline gallery: screenshot EVERY window at REF and write the set —
# plus a browsable index.md + per-shot sidecars — into OUTDIR, meant to be
# COMMITTED. This is the "spec" a later toolkit port byte-compares against
# (epic #420 Phase 0; porting playbook in .claude/rules/gui-apps.md).
#
#   scripts/visual/baseline.sh [REF] [OUTDIR]
#
# Defaults: REF=HEAD, OUTDIR=<repo>/.screenshots/baselines/<sha8>. The ref is
# checked out into a throwaway worktree and served with dev-server.py, so the
# gallery is pinned to the rev, not to whatever the working tree holds.
set -euo pipefail

REF="${1:-HEAD}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
SHA="$(git -C "$ROOT" rev-parse "$REF")"
OUT="${2:-$ROOT/.screenshots/baselines/${SHA:0:8}}"
DIR="$ROOT/scripts/visual"
PORT="${BASELINE_PORT:-8074}"

cd "$DIR"
[ -d node_modules ] || bun install
bunx playwright install chromium >/dev/null 2>&1 || true

WT="$ROOT/.git/visual-wt-baseline"
SERVER=""
cleanup() {
  [ -n "$SERVER" ] && kill "$SERVER" 2>/dev/null || true
  git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
}
trap cleanup EXIT

echo "→ baseline of $REF (${SHA:0:8}) → $OUT"
git -C "$ROOT" worktree add -f --detach "$WT" "$SHA" >/dev/null
( cd "$WT" && exec python3 dev-server.py "$PORT" ) >/dev/null 2>&1 &
SERVER=$!
for _ in $(seq 1 50); do
  curl -fsS "http://localhost:$PORT/index.html" >/dev/null 2>&1 && break
  sleep 0.2
done

mkdir -p "$OUT"
bun "$DIR/shoot-windows.mjs" --url "http://localhost:$PORT" --out "$OUT"
bun "$DIR/baseline-index.mjs" "$OUT" "$SHA" "$WT"
echo "→ gallery: $OUT/index.md"
