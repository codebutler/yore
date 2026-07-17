#!/usr/bin/env bash
# Rebuild vendor/stuffit/stuffit.wasm from the pinned stuffit-rs source + our
# C-ABI shim (shim/). Follows the self-built-wasm vendoring pattern
# (vendor/doom, vendor/wren): the committed .wasm runs as-is; you only need the
# Rust toolchain to *rebuild*.
#
# Toolchain (NOT in the default dev container — install per session):
#   rustup target add wasm32-unknown-unknown
# Then:
#   bash vendor/stuffit/build.sh
#
# See SOURCE.md for provenance and the pinned commit.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIN="913149c4f77bb97c2852c66501f27833248f3842" # stuffit-rs commit (see SOURCE.md)
REPO="https://github.com/benletchford/stuffit-rs"

command -v cargo >/dev/null || { echo "error: cargo not on PATH (install Rust)"; exit 1; }
rustup target list --installed 2>/dev/null | grep -qx wasm32-unknown-unknown \
  || { echo "error: run 'rustup target add wasm32-unknown-unknown' first"; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "→ cloning stuffit-rs @ ${PIN:0:12}"
git clone --quiet "$REPO" "$WORK/stuffit-rs"
git -C "$WORK/stuffit-rs" checkout --quiet "$PIN"

# Place our shim next to it so the path dependency resolves.
cp -r "$HERE/shim" "$WORK/shim"

echo "→ building shim → wasm32-unknown-unknown (release)"
( cd "$WORK/shim" && cargo build --release --target wasm32-unknown-unknown )

OUT="$WORK/shim/target/wasm32-unknown-unknown/release/stuffit_wasm_shim.wasm"
if command -v wasm-opt >/dev/null; then
  echo "→ wasm-opt -Oz"
  wasm-opt -Oz "$OUT" -o "$HERE/stuffit.wasm"
else
  echo "→ wasm-opt not found; copying unoptimized"
  cp "$OUT" "$HERE/stuffit.wasm"
fi

echo "✓ wrote $HERE/stuffit.wasm ($(wc -c < "$HERE/stuffit.wasm") bytes)"
