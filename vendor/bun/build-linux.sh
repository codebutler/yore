#!/usr/bin/env bash
# Build the Bun that Yore on Linux runs on, inside the build container
# (scripts/native/linux/build.sh), from the pinned commit of Eric's fork,
# https://github.com/codebutler/bun, and print its path.
#
# Why a fork: a program compiled ahead of time asks Linux to refuse its
# process new executable memory. Mesa's software renderer compiles its shaders
# in the app's own process, so without a GPU every app crashed as it drew.
# The fork's `--aot-allow-executable-memory` leaves that request out. It is
# upstream Bun but for that flag; drop this when a release has the flag.
#
# A program and the Bun that runs it must be the same build, so this Bun also
# compiles the apps. The macOS pin is build.sh's own.
set -euo pipefail

BUN_REPO="${BUN_REPO:-https://github.com/codebutler/bun.git}"
# Branch aot-allow-executable-memory-on-eb769f9e47: upstream main of
# 2026-12-22 (1.5.1 in development) and the flag.
BUN_REF="${BUN_REF:-75599d4d38df3b6bd3d3feba7fc453dcae49cf70}"
FLAG="--aot-allow-executable-memory"
cache="${YORE_LINUX_CACHE:-/b}/bun-fork"

log() { printf '[build-bun] %s\n' "$*" >&2; }
die() { log "$*"; exit 1; }

verify() {
  local revision help
  [[ -x "$1" ]] || return 1
  revision="$("$1" --revision 2>/dev/null)" || return 1
  [[ "$revision" == *"+${BUN_REF:0:9}" ]] || return 1
  help="$("$1" build --help 2>&1)" || return 1
  [[ "$help" == *"$FLAG"* ]]
}

out="$cache/$BUN_REF/bun"
if verify "$out"; then
  echo "$out"
  exit 0
fi
src="$cache/src"
if [[ ! -d "$src/.git" ]]; then
  mkdir -p "$src"
  git -C "$src" init -q
  git -C "$src" remote add origin "$BUN_REPO"
fi
git -C "$src" fetch -q --depth 1 origin "$BUN_REF"
git -C "$src" checkout -q --force --detach "$BUN_REF"
[[ "$(git -C "$src" rev-parse HEAD)" == "$BUN_REF" ]] || die "the checkout is not $BUN_REF"

# Bun builds with a Rust of its own choosing (rust-toolchain.toml).
export RUSTUP_HOME="$cache/rustup" CARGO_HOME="$cache/cargo" BUN_INSTALL="$cache/install"
# Its build scripts run on the stock Bun that bundles Yore.
export PATH="$CARGO_HOME/bin:$(dirname "${YORE_LINUX_BUN:-${YORE_LINUX_CACHE:-/b}/bun/bun}"):$PATH"
if [[ ! -x "$CARGO_HOME/bin/rustup" ]]; then
  # A Rust of a version checked by hash; the toolchain it fetches is the one
  # Bun names.
  declare -A rustup=(
    [aarch64]=62688ed6e38d7331725d3d7d6029811188350be85d74f07f6edf22929a8a9125
    [x86_64]=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13
  )
  machine="$(uname -m)"
  curl -fsSL "https://static.rust-lang.org/rustup/archive/1.29.4/$machine-unknown-linux-gnu/rustup-init" -o "$cache/rustup-init"
  echo "${rustup[$machine]}  $cache/rustup-init" | sha256sum --check --quiet - || die "rustup-init is not the one it should be"
  chmod 755 "$cache/rustup-init"
  "$cache/rustup-init" -y --no-modify-path --default-toolchain none --profile minimal >&2
fi
log "building $BUN_REF ($(clang --version | head -1))"
(cd "$src" && bun install --frozen-lockfile >&2 && bun run build:release >&2)
built="$src/build/release/bun"
verify "$built" || die "$built is not a build of $BUN_REF with $FLAG"
mkdir -p "$(dirname "$out")"
install -m 755 "$built" "$out.new"
mv -f "$out.new" "$out"
echo "$out"
