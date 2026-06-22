#!/usr/bin/env bash
# Builds the Mac Plus "esc" (emscripten) target of Mini vMac into
#   vendor/minivmac/minivmac.mjs  (ES6 module, exports default `emulator()` factory)
#   vendor/minivmac/minivmac.wasm
#
# Upstream: mihaip/minivmac — a fork of Gryphel's Mini vMac that adds the
# emscripten `esc` target (src/OSGLUESC.c). Upstream Gryphel Mini vMac has NO
# emscripten target. The esc build drives a global `workerApi` object (video
# blit, disk I/O, input lock, audio) instead of the DOM, and is linked
# `-s ENVIRONMENT=worker -s MODULARIZE -s EXPORT_ES6 -s EXPORT_NAME=emulator`
# — i.e. it is meant to run inside a Web Worker. js/wasm-worker/ is that host.
#
# Toolchain: any emscripten. Verified with Ubuntu's `emscripten` package
# (apt install emscripten — 3.1.69). No emsdk/Docker required.
# Rebuild, never hand-edit, the output.
set -euo pipefail
PIN=d57bcead53b68867b4c6aa1f3e4915ac669361f4
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git clone https://github.com/mihaip/minivmac "$WORK/minivmac"
git -C "$WORK/minivmac" checkout "$PIN"
cd "$WORK/minivmac"

# setup tool → generate the emscripten Makefile for the Plus variant.
# emscripten_setup.sh with no args = Mac Plus (per infinitemac's
# rebuild-all-emulators.sh). It runs: setup_t -t emsc -api esc -sound 1
# -drives 20 -sony-{tag,sum,dc42} 1, then generates the Makefile.
sh ./emscripten_setup.sh
emmake make -j"$(nproc)"

# The glue self-refers to "minivmac-Plus.wasm" via new URL(..., import.meta.url),
# so keep that exact wasm name; only the glue is renamed to a .mjs import path.
cp minivmac-Plus      "$HERE/minivmac.mjs"
cp minivmac-Plus.wasm "$HERE/minivmac-Plus.wasm"
echo "Built: $HERE/minivmac.mjs + minivmac-Plus.wasm"
