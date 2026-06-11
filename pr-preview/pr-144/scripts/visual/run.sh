#!/usr/bin/env bash
# Visual-regression before/after for every windowed app.
#
#   scripts/visual/run.sh [BEFORE_REF] [AFTER_REF]
#
# Defaults: BEFORE=26e5fc5 (the commit just before shadow-DOM isolation),
# AFTER=HEAD. For an isolation-only diff with no main-merge noise, use
#   scripts/visual/run.sh 26e5fc5 31d1282
#
# It checks out each ref into a throwaway git worktree, serves it with
# dev-server.py, screenshots every window (shoot-windows.mjs), then diffs
# the two sets (png-diff.mjs) into shots/diff/report.html.
#
# Prereqs (installed on first run): bun, and `bunx playwright install chromium`.
set -euo pipefail

BEFORE="${1:-26e5fc5}"
AFTER="${2:-HEAD}"
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DIR="$ROOT/scripts/visual"
SHOTS="$DIR/shots"

cd "$DIR"
[ -d node_modules ] || bun install
bunx playwright install chromium >/dev/null 2>&1 || true

rm -rf "$SHOTS"; mkdir -p "$SHOTS"

WORKTREES=()
SERVERS=()
cleanup() {
  for pid in "${SERVERS[@]:-}"; do kill "$pid" 2>/dev/null || true; done
  for wt in "${WORKTREES[@]:-}"; do git -C "$ROOT" worktree remove --force "$wt" 2>/dev/null || true; done
}
trap cleanup EXIT

shoot() {
  local ref="$1" label="$2" port="$3"
  local wt="$ROOT/.git/visual-wt-$label"
  echo "→ [$label] checkout $ref + serve on :$port"
  git -C "$ROOT" worktree add -f --detach "$wt" "$ref" >/dev/null
  WORKTREES+=("$wt")
  ( cd "$wt" && exec python3 dev-server.py "$port" ) >/dev/null 2>&1 &
  SERVERS+=("$!")
  # Wait for the server to answer.
  for _ in $(seq 1 50); do
    curl -fsS "http://localhost:$port/index.html" >/dev/null 2>&1 && break
    sleep 0.2
  done
  bun "$DIR/shoot-windows.mjs" --url "http://localhost:$port" --out "$SHOTS/$label"
}

shoot "$BEFORE" before 8071
shoot "$AFTER"  after  8072

echo "→ diffing"
bun "$DIR/png-diff.mjs" "$SHOTS/before" "$SHOTS/after" "$SHOTS/diff"
