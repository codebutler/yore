#!/usr/bin/env bash
# Rebuild BoxedWine ST web with the WASM JIT + Yore bridges:
#   BOXEDWINE_YORE_VNET  — sockets → vnet.hostConnect (yore-net.js)
#   BOXEDWINE_YORE_WM    — /dev/yorewm → WineRootlessHost (yore-wm.js)
#   BOXEDWINE_YORE_AUDIO — OSS /dev/dsp → js/audio.ts (yore-audio.js)
# CPU: `make jit` (BOXEDWINE_WASM_JIT), not the interpreter `make release`.
# Requires emsdk on PATH (emcc). Pin: master SHA below (JIT is not in 26R1.0).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${BOXEDWINE_SRC:-/tmp/Boxedwine-yore-build}"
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
git apply "$ROOT/patches/yorewm.patch"
git apply "$ROOT/patches/yoreaudio.patch"
git apply "$ROOT/patches/makefile-jit-yore.patch"
# These pinned upstream files use CRLF. Normalize them so the diagnostics
# patch stays reviewable and does not carry carriage returns as trailing space.
perl -pi -e 's/\r$//' source/kernel/kprocess.cpp source/kernel/kscheduler.cpp source/kernel/syscall.cpp
git apply --unidiff-zero "$ROOT/patches/launch-hotloop-diagnostics.patch"
git apply "$ROOT/patches/launch-diagnostics.patch"
git apply --ignore-space-change "$ROOT/patches/launch-hotloop-hook.patch"
git apply "$ROOT/patches/worker-mainloop-setimmediate.patch"
git apply "$ROOT/patches/buffered-wine-profile.patch"
cp "$ROOT/devs/devyorewm.cpp" source/kernel/devs/devyorewm.cpp
cp "$ROOT/diagnostics/yore-profile.cpp" source/kernel/yore-profile.cpp
cp "$ROOT/diagnostics/yore-profile.h" source/kernel/yore-profile.h
cp "$ROOT/yore-net.js" project/emscripten/yore-net.js
cp "$ROOT/yore-wm.js" project/emscripten/yore-wm.js
cp "$ROOT/yore-audio.js" project/emscripten/yore-audio.js

cd project/emscripten
make jit -j"$(nproc)"
cp Build/Jit/boxedwine.js Build/Jit/boxedwine.wasm "$ROOT/"
echo "Installed JIT build into $ROOT"
ls -lh "$ROOT/boxedwine.js" "$ROOT/boxedwine.wasm"
