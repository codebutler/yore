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

# ISO-builder tests (js/vfs/iso-builder.js, disc-package build scripts) shell
# out to the xorriso CLI, which isn't in the base image — every remote
# session otherwise fails the same 16 `bun test` cases on a fresh container.
if ! command -v xorriso >/dev/null 2>&1; then
  sudo apt-get update -qq && sudo apt-get install -y -qq xorriso
fi

# Root dev deps: oxlint, oxfmt, typescript, bun test deps.
bun install

# Headless Linux/Wasm test harness deps (playwright lib).
(cd scripts/linux-demo && bun install)

# Visual-regression harness deps (best-effort; not every session needs it).
(cd scripts/visual && bun install) || true

# Chromium matching the installed Playwright version (a stale cached browser
# rev — e.g. chromium-1194 vs 1223 — otherwise fails at launch time).
bunx playwright install chromium || true
