#!/usr/bin/env bash
# Rebuild BoxedWine ST web with pc bridges:
#   BOXEDWINE_PC_VNET  — sockets → vnet.hostConnect (pc-net.js)
#   BOXEDWINE_PC_WM    — /dev/pcwm → WineRootlessHost (pc-wm.js)
#   BOXEDWINE_PC_AUDIO — OSS /dev/dsp → js/audio.ts (pc-audio.js)
#   X11→PCWM rootless  — showWindow/putBitsOnWnd emit CREATE/FLUSH (Wine 6)
# Requires emsdk on PATH (emcc). Pins source to 26R1.0 + patches.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${BOXEDWINE_SRC:-/tmp/Boxedwine-pc-build}"
TAG="${BOXEDWINE_TAG:-26R1.0}"

if [[ ! -d "$SRC/.git" ]]; then
  git clone --depth 1 --branch "$TAG" https://github.com/danoon2/Boxedwine.git "$SRC"
fi
cd "$SRC"
# Reset patch targets so re-runs are idempotent
git checkout -- \
  source/kernel/knativesocket.cpp \
  source/sdl/startupArgs.cpp \
  platform/sdl/kdspaudio.cpp \
  platform/sdl/knativesystem.cpp \
  platform/sdl/knativescreenSDL.cpp \
  project/emscripten/makefile
rm -f include/devpcwm.h source/kernel/devs/devpcwm.cpp
rm -f include/pcwm_emit.h source/kernel/pcwm_emit.cpp
git apply "$ROOT/patches/sockets-vnet-26R1.patch"
git apply "$ROOT/patches/pcwm-26R1.patch"
git apply "$ROOT/patches/pcaudio-26R1.patch"
git apply "$ROOT/patches/pcwm-rootless-x11-26R1.patch"
# Emit helpers + /dev/pcwm reassembly (guest write() is page-split ~4KB).
cp "$ROOT/pcwm-emit/pcwm_emit.h" include/pcwm_emit.h
cp "$ROOT/pcwm-emit/pcwm_emit.cpp" source/kernel/pcwm_emit.cpp
cp "$ROOT/pcwm-emit/devpcwm.cpp" source/kernel/devs/devpcwm.cpp
cp "$ROOT/pc-net.js" project/emscripten/pc-net.js
cp "$ROOT/pc-wm.js" project/emscripten/pc-wm.js
cp "$ROOT/pc-audio.js" project/emscripten/pc-audio.js
# makefile flags (idempotent). kernel/devs/*.cpp + pcwm_emit.cpp are covered
# via $(wildcard …/source/kernel/**/*.cpp) and source/kernel/*.cpp.
mf=project/emscripten/makefile
grep -q BOXEDWINE_PC_VNET "$mf" || sed -i \
  -e 's/CPPFLAGS ?= -O3 /CPPFLAGS ?= -O3 -DBOXEDWINE_PC_VNET /' \
  -e 's|--shell-file $(SHELL_FILE)|--shell-file $(SHELL_FILE) --js-library=pc-net.js|' \
  -e 's|"ERRNO_CODES"|"ERRNO_CODES", "UTF8ToString"|' \
  "$mf"
grep -q BOXEDWINE_PC_WM "$mf" || sed -i \
  -e 's/CPPFLAGS ?= -O3 /CPPFLAGS ?= -O3 -DBOXEDWINE_PC_WM /' \
  -e 's|--js-library=pc-net.js|--js-library=pc-net.js --js-library=pc-wm.js|' \
  "$mf"
grep -q BOXEDWINE_PC_AUDIO "$mf" || sed -i \
  -e 's/CPPFLAGS ?= -O3 /CPPFLAGS ?= -O3 -DBOXEDWINE_PC_AUDIO /' \
  -e 's|--js-library=pc-wm.js|--js-library=pc-wm.js --js-library=pc-audio.js|' \
  "$mf"
cd project/emscripten
make release
cp Build/Release/boxedwine.js Build/Release/boxedwine.wasm "$ROOT/"
echo "Installed into $ROOT"
