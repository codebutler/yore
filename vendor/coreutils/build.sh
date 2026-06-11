#!/usr/bin/env bash
# Build the uutils/coreutils multicall binary → wasm32-wasip1 (the real
# `ls`/`cat`/`cp`/… the terminal runs over the VFS, §14 of docs/terminal.md).
#
# Self-contained-WASM subvendor (doom/wren pattern): no build.json, so
# vendor/build.sh skips it; the committed coreutils.wasm runs as-is. You only
# need the toolchain to REBUILD.
#
# Toolchain (NOT all in the default cloud container — install per session):
#   - rustup + cargo (rustc ≥ 1.88; uutils 0.9.0 MSRV)
#   - the wasm target:  rustup target add wasm32-wasip1
#
# Pinned to uutils 0.9.0, built with --no-default-features --features
# feat_wasm (the ~74 wasm-safe applets; the default features pull in unix-only
# crates that don't build for wasm). Size-optimized (opt-level=z + lto +
# strip) → ~7.5 MB.
#
# Reproduce:
#   vendor/coreutils/build.sh
set -euo pipefail

VER="0.9.0"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

log() { printf '\033[1;36m[coreutils]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[coreutils]\033[0m %s\n' "$*" >&2; exit 1; }

command -v cargo >/dev/null || die "cargo missing — install rustup (https://rustup.rs)"
rustup target list --installed 2>/dev/null | grep -qx wasm32-wasip1 \
  || die "wasm target missing — run: rustup target add wasm32-wasip1"

log "fetching uutils/coreutils $VER"
curl -sSL "https://codeload.github.com/uutils/coreutils/tar.gz/refs/tags/$VER" -o "$WORK/src.tgz"
tar xzf "$WORK/src.tgz" -C "$WORK"
SRC="$WORK/coreutils-$VER"

# wasi-pwd-chdir.patch: chdir(getenv("PWD")) at multicall-main start, so
# wasi-libc's emulated cwd (default "/") matches the shell's cwd and relative
# paths resolve correctly (the ash-m3-m4.patch fix, applied to uutils).
log "applying wasi-pwd-chdir.patch"
( cd "$SRC" && patch -p1 < "$HERE/wasi-pwd-chdir.patch" )

log "building wasm32-wasip1 (feat_wasm, size-optimized) — a few minutes"
( cd "$SRC" && cargo build --release --target wasm32-wasip1 \
    --no-default-features --features feat_wasm \
    --config 'profile.release.strip="symbols"' \
    --config 'profile.release.opt-level="z"' \
    --config 'profile.release.lto=true' )

cp "$SRC/target/wasm32-wasip1/release/coreutils.wasm" "$HERE/coreutils.wasm"
cp "$SRC/LICENSE" "$HERE/LICENSE"

# Regenerate the applet manifest (the /bin mount list) from feat_wasm.
node -e '
  const fs = require("fs");
  const cargo = fs.readFileSync(process.argv[1], "utf8");
  const m = cargo.match(/feat_wasm = \[([\s\S]*?)\]/);
  const names = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]).sort();
  fs.writeFileSync(process.argv[2], JSON.stringify(names) + "\n");
  console.error("[coreutils] applets: " + names.length);
' "$SRC/Cargo.toml" "$HERE/applets.json"

log "done — $(wc -c < "$HERE/coreutils.wasm") bytes, $(node -e "console.log(require('$HERE/applets.json').length)") applets"
