#!/usr/bin/env bash
# Build the Bun that native app bundles carry, from the pinned commit of
# Eric's fork, https://github.com/codebutler/bun, and print its path.
#
# Why a fork: the native loop's AppKit mode (YORE_NATIVE_LOOP=appkit,
# sdk/platform/native/yore-native/src/skia/native_loop.rs) installs its idle
# wait through `us_loop_set_idle_wait_v2`, which stock Bun does not have.
# Runtime changes land in the fork first (a PR within codebutler/bun); this
# script only builds an exact fork commit. Never open issues or PRs on, or
# otherwise contact, oven-sh/bun.
#
# A `--bun` bundle embeds the Bun that runs build-app.ts, so build with this
# one (build-app.ts refuses `--loop appkit` with any Bun that lacks the hook):
#   BUN="$(vendor/bun/build.sh)"
#   "$BUN" scripts/native/scriptc/standalone/build-app.ts glyphs --bun --loop appkit ...
#
# Usage:
#   ./build.sh                     # pinned ref below; reuses a verified build
#   BUN_REF=<sha> ./build.sh
#   BUN_SRC=/path/to/bun ./build.sh   # build a local checkout, don't clone
#
# Needs what Bun's own build needs on macOS: LLVM 23 (Homebrew llvm@23),
# rustup, cmake, ninja, and the stock Bun below to run the build scripts. A
# release build takes about half an hour on an M-series Mac.

set -euo pipefail

BUN_REPO="${BUN_REPO:-https://github.com/codebutler/bun.git}"
# Tag idle-wait-v3: codebutler/bun#1 and #2 rebased onto upstream main
# aa028373c5 (1.5.0 development, after 1.4.6-canary.1; it compiles ahead of
# time). The hook is unchanged, so its symbol stays us_loop_set_idle_wait_v2:
# the tag counts rebases, the symbol counts ABI versions.
BUN_REF="${BUN_REF:-414877b2d9eae778f93a59aa328729f4f1661a48}"
# The stock Bun that runs Bun's build scripts (CI's version), and the LLVM
# major Bun's build requires.
BOOTSTRAP_VERSION="1.4.5"
LLVM_MAJOR="23"
# The export the native loop looks up (native_loop.rs `HOOK`).
HOOK="_us_loop_set_idle_wait_v2"
CACHE="${YORE_BUN_CACHE:-$HOME/Library/Caches/Yore Native/bun}"

log() { printf '\033[1;36m[build-bun]\033[0m %s\n' "$*" >&2; }
die() {
  printf '\033[1;31m[build-bun]\033[0m %s\n' "$*" >&2
  exit 1
}

# Whether `$1` is a Bun that exports the hook and, with a second argument,
# was built from that commit (`bun --revision` ends `+<short sha>`).
verify() {
  local bin="$1" ref="${2:-}"
  [[ -x "$bin" ]] || return 1
  # Read whole: `grep -q` closing the pipe early fails it under pipefail.
  local exports
  exports="$(dyld_info -exports "$bin" 2>/dev/null)" || return 1
  grep -q "[[:space:]]$HOOK\$" <<<"$exports" || return 1
  if [[ -n "$ref" ]]; then
    local revision
    revision="$("$bin" --revision 2>/dev/null)" || return 1
    [[ "$revision" == *"+${ref:0:9}" ]] || return 1
  fi
}

out="$CACHE/$BUN_REF/bun"
if [[ -z "${BUN_SRC:-}" && -e "$out" ]]; then
  if verify "$out" "$BUN_REF"; then
    echo "$out"
    exit 0
  fi
  log "the cached $out is not a build of $BUN_REF with $HOOK: rebuilding"
  rm -f "$out"
fi

for dir in /opt/homebrew/opt/llvm@${LLVM_MAJOR}/bin /usr/local/opt/llvm@${LLVM_MAJOR}/bin "$HOME/.cargo/bin"; do
  [[ -d "$dir" ]] && PATH="$dir:$PATH"
done
export PATH

bootstrap="$(bun --version 2>/dev/null || true)"
[[ "$bootstrap" == "$BOOTSTRAP_VERSION" ]] ||
  die "Bun's build scripts need stock Bun $BOOTSTRAP_VERSION on PATH (found '${bootstrap:-none}')"
clang_version="$(clang --version 2>/dev/null | head -1 || true)"
[[ "$clang_version" == *"clang version $LLVM_MAJOR."* ]] ||
  die "Bun's build needs LLVM $LLVM_MAJOR first on PATH (found '${clang_version:-none}')"

# One build at a time: builds share the checkout under $CACHE/src.
mkdir -p "$CACHE"
lock="$CACHE/.lock"
if ! mkdir "$lock" 2>/dev/null; then
  die "another build holds $lock (remove it if no build is running)"
fi
trap 'rm -rf "$lock"' EXIT

if [[ -n "${BUN_SRC:-}" ]]; then
  src="$BUN_SRC"
  if [[ -n "$(git -C "$src" status --porcelain --untracked-files=no)" ]]; then
    log "WARNING: $src has uncommitted changes; this build is not $(git -C "$src" rev-parse --short HEAD)"
  fi
else
  src="$CACHE/src"
  if [[ ! -d "$src/.git" ]]; then
    log "cloning $BUN_REPO"
    git clone --filter=blob:none --no-checkout "$BUN_REPO" "$src" >&2
  fi
  git -C "$src" fetch --filter=blob:none origin "$BUN_REF" >&2
  git -C "$src" checkout --force --detach "$BUN_REF" >&2
  [[ "$(git -C "$src" rev-parse HEAD)" == "$BUN_REF" ]] || die "the checkout is not $BUN_REF"
fi

log "building $(git -C "$src" rev-parse --short HEAD) (release; Bun $bootstrap, $clang_version)"
(cd "$src" && bun run build:release >&2)

built="$src/build/release/bun"
if [[ -n "${BUN_SRC:-}" ]]; then
  verify "$built" || die "$built does not export $HOOK"
  echo "$built"
  exit 0
fi
verify "$built" "$BUN_REF" || die "$built is not a build of $BUN_REF exporting $HOOK"
mkdir -p "$(dirname "$out")"
# Copied under a temporary name and renamed: an interrupted copy never
# leaves a truncated binary where the next run would reuse it.
tmp="$out.tmp.$$"
cp "$built" "$tmp"
verify "$tmp" "$BUN_REF" || die "the copy of $built did not verify"
mv -f "$tmp" "$out"
echo "$out"
