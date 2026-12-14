#!/usr/bin/env bash
# Build the Bun that native app bundles carry, from the pinned commit of
# Eric's fork, https://github.com/codebutler/bun, and print its path.
#
# Why a fork: the native loop's AppKit mode (YORE_NATIVE_LOOP=appkit,
# sdk/platform/native/yore-native/src/skia/native_loop.rs) installs its idle
# wait through `us_loop_set_idle_wait`, which stock Bun does not have. A
# bundle built with stock Bun still runs; its loop polls and logs
# "[native-loop] polling: ...". Runtime changes land in the fork first (a PR
# within codebutler/bun); this script only builds an exact fork commit. Never
# open issues or PRs on, or otherwise contact, oven-sh/bun.
#
# A `--bun` bundle embeds the Bun that runs build-app.ts, so build with this
# one:
#   BUN="$(vendor/bun/build.sh)"
#   "$BUN" scripts/native/scriptc/standalone/build-app.ts glyphs --bun ...
#
# Usage:
#   ./build.sh                     # pinned ref below; reuses a finished build
#   BUN_REF=<sha> ./build.sh
#   BUN_SRC=/path/to/bun ./build.sh   # build a local checkout, don't clone
#
# Needs what Bun's own build needs on macOS: LLVM 23 (Homebrew llvm@23),
# rustup, cmake, ninja and a stock Bun to run the build scripts. A release
# build takes about half an hour on an M-series Mac.

set -euo pipefail

BUN_REPO="${BUN_REPO:-https://github.com/codebutler/bun.git}"
# codebutler/bun#1, on ff812d4205 (1.4.6-canary.1, the canary that compiles
# ahead of time): us_loop_set_idle_wait.
BUN_REF="${BUN_REF:-683d16643ddf454c9266a0f80e39c8c2927176a8}"
CACHE="${YORE_BUN_CACHE:-$HOME/Library/Caches/Yore Native/bun}"

log() { printf '\033[1;36m[build-bun]\033[0m %s\n' "$*" >&2; }

out="$CACHE/$BUN_REF/bun"
if [[ -z "${BUN_SRC:-}" && -x "$out" ]]; then
  echo "$out"
  exit 0
fi

if [[ -n "${BUN_SRC:-}" ]]; then
  src="$BUN_SRC"
else
  src="$CACHE/src"
  if [[ ! -d "$src/.git" ]]; then
    log "cloning $BUN_REPO"
    git clone --filter=blob:none --no-checkout "$BUN_REPO" "$src" >&2
  fi
  git -C "$src" fetch --filter=blob:none origin "$BUN_REF" >&2
  git -C "$src" checkout --detach "$BUN_REF" >&2
fi

for dir in /opt/homebrew/opt/llvm@23/bin /usr/local/opt/llvm@23/bin "$HOME/.cargo/bin"; do
  [[ -d "$dir" ]] && PATH="$dir:$PATH"
done
export PATH

log "building $(git -C "$src" rev-parse --short HEAD) (release)"
(cd "$src" && bun run build:release >&2)

if [[ -n "${BUN_SRC:-}" ]]; then
  echo "$src/build/release/bun"
else
  mkdir -p "$(dirname "$out")"
  cp "$src/build/release/bun" "$out"
  echo "$out"
fi
