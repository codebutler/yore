#!/usr/bin/env bash
# Capture v1 (current / production) UI screenshots as the visual PARITY TARGET
# for the v2 rewrite.
#
#   scripts/visual/ref-v1.sh [REF] [ONLY]
#     REF   git ref to capture v1 from   (default: origin/main)
#     ONLY  comma list of app ids        (default: a chrome+controls set;
#                                          pass "" to capture every window)
#
# WHY THIS IS NOT A PIXEL DIFF: v2 is a ground-up rewrite (emotion-hashed
# classes vs cb-*, SES-mounted, different markup), so a pixel diff against v1
# is ~100% delta everywhere — all noise. Instead these shots are the reference
# the per-phase VISUAL review compares v2 against SIDE-BY-SIDE via agent
# vision-judgment: "does the v2 widget/app match the intended v1 look?" The
# spec's goal is behavioral + visual parity with the current desktop, so v1 is
# the source of truth for "what it should look like". (Pixel-diff stays the
# right tool for WITHIN-v2 regressions later — see run.sh.)
#
# Output: scripts/visual/ref-v1/<name>.png + manifest.json. Re-run after main
# moves to refresh the target. Reuses the run.sh worktree+serve+shoot mechanism.
set -euo pipefail

REF="${1:-origin/main}"
# filer  → cb-window chrome + sidebar/toolbar/statusbar
# calc   → button grid (Button-variant parity)
# settings,notes,internals → form controls, lists, tables (primitive parity)
ONLY="${2:-filer,calc,settings,notes,internals}"

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DIR="$ROOT/scripts/visual"
OUT="$DIR/ref-v1"
PORT=8099
WT="$ROOT/.git/ref-v1-wt"

cd "$DIR"
[ -d node_modules ] || bun install
bunx playwright install chromium >/dev/null 2>&1 || true
rm -rf "$OUT"; mkdir -p "$OUT"

cleanup() {
  [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null || true
  git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
}
trap cleanup EXIT

echo "→ ref-v1: checkout $REF into a worktree + serve on :$PORT"
git -C "$ROOT" worktree remove --force "$WT" 2>/dev/null || true
git -C "$ROOT" worktree add -f --detach "$WT" "$REF" >/dev/null
( cd "$WT" && exec python3 dev-server.py "$PORT" ) >/dev/null 2>&1 &
SRV=$!

for _ in $(seq 1 80); do
  curl -sf "http://localhost:$PORT/index.html" >/dev/null && break
  sleep 0.1
done

echo "→ ref-v1: shooting v1 windows (${ONLY:-ALL}) → $OUT"
bun shoot-windows.mjs --url "http://localhost:$PORT" --out "$OUT" ${ONLY:+--only "$ONLY"}
echo "v1 reference shots ready → $OUT (the visual-review parity target)"
