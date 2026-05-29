#!/usr/bin/env bash
# scripts/wpt/setup-corpus.sh
#
# Initialize the WPT submodule with a sparse, blob-filtered partial
# clone of just the css-* directories we test against. Full WPT is
# ~2-3 GB; our slice is ~7 MB.
#
# Idempotent: skips if css/css-backgrounds is already populated.
#
# CI runs this once before `bun test` (no Playwright needed for tests,
# only for the offline `capture-baselines.mjs` step). Local devs run
# it once after the first project clone.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CORPUS="$SCRIPT_DIR/wpt-corpus"

if [[ -f "$CORPUS/css/css-backgrounds/META.yml" ]]; then
  echo "wpt-corpus already populated, skipping."
  exit 0
fi

mkdir -p "$CORPUS"
cd "$CORPUS"
if [[ ! -d .git ]]; then
  git init -q
  git remote add origin https://github.com/web-platform-tests/wpt.git
fi
git sparse-checkout init --cone
git sparse-checkout set css/css-backgrounds

# Resolve the pinned SHA from the parent repo's gitlink (this is what
# `git submodule status` reports as the current submodule commit).
PIN="$(git -C "$SCRIPT_DIR/../.." submodule status scripts/wpt/wpt-corpus | awk '{print $1}' | tr -d -)"
if [[ -z "$PIN" ]]; then
  echo "could not resolve WPT submodule pin from parent repo" >&2
  exit 1
fi

git fetch --depth=1 --filter=blob:none origin "$PIN"
git checkout FETCH_HEAD

echo "wpt-corpus ready at $CORPUS ($(du -sh . | awk '{print $1}'))"
