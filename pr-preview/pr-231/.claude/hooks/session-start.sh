#!/bin/bash
# SessionStart hook (issue #129, proposal 5): make a fresh cloud container able
# to run the CI gates (oxlint/oxfmt/tsc via bun) and the headless Playwright
# tests without paying for missing deps / browser-version mismatches mid-task.
set -euo pipefail

# Web/remote sessions only — local checkouts manage their own deps.
if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
  exit 0
fi

cd "$CLAUDE_PROJECT_DIR"

# Root dev deps: oxlint, oxfmt, typescript, bun test deps.
bun install

# Headless Linux/Wasm test harness deps (playwright lib).
(cd scripts/linux-demo && bun install)

# Visual-regression harness deps (best-effort; not every session needs it).
(cd scripts/visual && bun install) || true

# Chromium matching the installed Playwright version (a stale cached browser
# rev — e.g. chromium-1194 vs 1223 — otherwise fails at launch time).
bunx playwright install chromium || true
