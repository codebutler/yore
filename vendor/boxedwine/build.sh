#!/usr/bin/env bash
# Rebuild BoxedWine ST web with the WASM JIT + pc bridges:
#   BOXEDWINE_PC_VNET  — sockets → vnet.hostConnect (pc-net.js)
#   BOXEDWINE_PC_WM    — /dev/pcwm → WineRootlessHost (pc-wm.js)
#   BOXEDWINE_PC_AUDIO — OSS /dev/dsp → js/audio.ts (pc-audio.js)
# CPU: `make jit` (BOXEDWINE_WASM_JIT), not the interpreter `make release`.
# Requires emsdk on PATH (emcc). Pin: master SHA below (JIT is not in 26R1.0).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${BOXEDWINE_SRC:-/tmp/Boxedwine-pc-build}"
# master 2026-08-06 — "build fix for non jit cores" (PR #151 JIT is merged).
PIN="${BOXEDWINE_PIN:-e6f66edc26fd33d81542ae206ca8968cbc02bb6f}"

if [[ ! -d "$SRC/.git" ]]; then
  git clone https://github.com/danoon2/Boxedwine.git "$SRC"
fi
cd "$SRC"
git fetch --depth 1 origin "$PIN" || git fetch origin
git checkout --force "$PIN"
git clean -fdx -- source platform include project/emscripten/makefile || true

git apply "$ROOT/patches/sockets-vnet.patch"
git apply "$ROOT/patches/pcwm.patch"
git apply "$ROOT/patches/pcaudio.patch"
git apply "$ROOT/patches/makefile-jit-pc.patch"
cp "$ROOT/devs/devpcwm.cpp" source/kernel/devs/devpcwm.cpp
cp "$ROOT/pc-net.js" project/emscripten/pc-net.js
cp "$ROOT/pc-wm.js" project/emscripten/pc-wm.js
cp "$ROOT/pc-audio.js" project/emscripten/pc-audio.js

cd project/emscripten
make jit -j"$(nproc)"
cp Build/Jit/boxedwine.js Build/Jit/boxedwine.wasm "$ROOT/"
echo "Installed JIT build into $ROOT"
ls -lh "$ROOT/boxedwine.js" "$ROOT/boxedwine.wasm"
