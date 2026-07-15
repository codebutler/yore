#!/usr/bin/env bash
# Rebuild the vendored TamaLIB wasm build (tamalib.mjs + tamalib.wasm).
#
# TamaLIB (https://github.com/jcrona/tamalib, GPL-2.0-or-later — see LICENSE)
# is Jean-Christophe Rona's hardware-agnostic first-gen Tamagotchi (E0C6S46)
# emulation library. Our wrapper (tama_wasm.c, this directory) supplies the
# HAL: the copyrighted P1 ROM is user-supplied at RUNTIME (written into a
# wasm-side buffer — never compiled in, never committed), the LCD/icon/sound
# state is exposed as heap buffers that JS polls, and pacing is cooperative
# (tama_run() steps only while emulated time lags the wall clock). The Legacy
# app (js/apps/legacy/) runs this module inside a Worker.
#
# Output is an ES6 MODULARIZE'd factory (createTamalib) so each launch gets
# an isolated instance — no classic-script window globals, safe to relaunch.
#
# Re-run to refresh; bump TAMALIB_VERSION below and re-record the artifact
# sha256s in SOURCE.md. Requires network (clones emsdk + tamalib).
set -euo pipefail

TAMALIB_VERSION="ce304d55f9a73c60232ce3f552e7983db3fa399c" # tamalib master @ 2026-07
EMSDK_VERSION="3.1.74"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"

if command -v emcc >/dev/null; then
  echo ">> Using emcc on PATH: $(command -v emcc)"
else
  echo ">> Fetching emsdk $EMSDK_VERSION"
  git clone --depth 1 https://github.com/emscripten-core/emsdk "$WORK/emsdk"
  "$WORK/emsdk/emsdk" install "$EMSDK_VERSION"
  "$WORK/emsdk/emsdk" activate "$EMSDK_VERSION"
  # shellcheck disable=SC1091
  source "$WORK/emsdk/emsdk_env.sh"
fi

echo ">> Cloning tamalib @ $TAMALIB_VERSION"
git clone https://github.com/jcrona/tamalib "$WORK/tamalib"
git -C "$WORK/tamalib" checkout "$TAMALIB_VERSION"

# TamaLIB expects the integrator's hal_types.h one level above its sources.
cp "$HERE/hal_types.h" "$HERE/tama_wasm.c" "$WORK/"

echo ">> Compiling"
(
  cd "$WORK" && emcc \
    -Oz \
    -DE0C6S46_SUPPORT \
    -sMODULARIZE=1 \
    -sEXPORT_ES6=1 \
    -sEXPORT_NAME=createTamalib \
    -sENVIRONMENT=worker,web \
    -sINITIAL_MEMORY=4MB \
    -sALLOW_MEMORY_GROWTH=0 \
    -sFILESYSTEM=0 \
    -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32,HEAPF32 \
    -sEXPORTED_FUNCTIONS=_tama_rom_buffer,_tama_rom_buffer_size,_tama_init,_tama_run,_tama_button,_tama_screen,_tama_icons,_tama_frame,_tama_sound,_tama_state_buffer,_tama_state_size,_tama_save,_tama_load \
    --no-entry \
    tama_wasm.c tamalib/cpu.c tamalib/hw.c tamalib/tamalib.c \
    -o "$HERE/tamalib.mjs"
)

echo ">> Done"
ls -la "$HERE/tamalib.mjs" "$HERE/tamalib.wasm"
echo ">> sha256 (record in SOURCE.md):"
sha256sum "$HERE/tamalib.mjs" "$HERE/tamalib.wasm"
