#!/usr/bin/env bash
# Rebuild BoxedWine ST web with pc vnet socket bridge (BOXEDWINE_PC_VNET).
# Requires emsdk on PATH (emcc). Pins source to 26R1.0 + sockets-vnet patch.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
SRC="${BOXEDWINE_SRC:-/tmp/Boxedwine-pc-build}"
TAG="${BOXEDWINE_TAG:-26R1.0}"

if [[ ! -d "$SRC/.git" ]]; then
  git clone --depth 1 --branch "$TAG" https://github.com/danoon2/Boxedwine.git "$SRC"
fi
cd "$SRC"
git checkout -- source/kernel/knativesocket.cpp
git apply "$ROOT/patches/sockets-vnet-26R1.patch"
cp "$ROOT/pc-net.js" project/emscripten/pc-net.js
# makefile flags (idempotent)
mf=project/emscripten/makefile
grep -q BOXEDWINE_PC_VNET "$mf" || sed -i \
  -e 's/CPPFLAGS ?= -O3 /CPPFLAGS ?= -O3 -DBOXEDWINE_PC_VNET /' \
  -e 's|--shell-file $(SHELL_FILE)|--shell-file $(SHELL_FILE) --js-library=pc-net.js|' \
  -e 's|"ERRNO_CODES"|"ERRNO_CODES", "UTF8ToString"|' \
  "$mf"
cd project/emscripten
make release
cp Build/Release/boxedwine.js Build/Release/boxedwine.wasm "$ROOT/"
echo "Installed into $ROOT"
