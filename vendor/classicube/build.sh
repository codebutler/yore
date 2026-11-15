#!/usr/bin/env bash
# Rebuild the vendored ClassiCube web client.
#
# ClassiCube (https://github.com/UnknownShadow200/ClassiCube, modified BSD —
# see LICENSE) is a from-scratch Minecraft Classic engine in C. Its web target
# compiles with Emscripten to a single-threaded, classic-script glue
# (ClassiCube.js) + wasm (ClassiCube.wasm), WebGL-rendered. Single-threaded =
# no SharedArrayBuffer, so it runs fine under the desktop's COOP/COEP
# cross-origin isolation. We drive it main-thread from js/apps/classicube/
# (the interop is deeply DOM-coupled — 2D-canvas font rendering, clipboard,
# on-screen keyboard, fullscreen — so a Worker/OffscreenCanvas port is not
# viable; off-thread WebGL additionally hits emscripten's EGL-proxies-to-main
# wall, and software rendering would make a 3D voxel engine unplayable).
#
# We build a MODULARIZE'd factory (createClassiCube) — required for relaunch:
# a classic-script glue re-injected on the second launch throws "Identifier
# 'ExitStatus' already declared" (top-level lexical bindings can't redeclare).
# The factory isolates each launch in its own closure. A post-build codemod
# (patch-glue.mjs) teaches emscripten's findEventTarget to resolve the "#canvas"
# selector straight to Module.canvas (it otherwise document.querySelector's,
# which can't pierce the cb-window's shadow root). The one source patch
# (interop-texturepack.patch) makes the default texture pack load from CCFS —
# seeded offline from the vendored default.zip via a blob URL — instead of
# fetching classicube.net/static/default.zip (unreachable + COEP-blocked).
#
# Re-run to refresh; bump CC_VERSION below and re-record the sha256s in SOURCE.md.
set -euo pipefail

CC_VERSION="4c996331bf60b4ba8d0f7f6200f5b77f011ea6e8" # ClassiCube master @ 2026-07
EMSDK_VERSION="3.1.74"
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"

echo ">> Fetching emsdk $EMSDK_VERSION"
git clone --depth 1 https://github.com/emscripten-core/emsdk "$WORK/emsdk"
"$WORK/emsdk/emsdk" install "$EMSDK_VERSION"
"$WORK/emsdk/emsdk" activate "$EMSDK_VERSION"
# shellcheck disable=SC1091
source "$WORK/emsdk/emsdk_env.sh"
# The system emscripten cache is frozen + root-owned; use a writable copy.
cp -a "$(dirname "$(command -v emcc)")/cache" "$WORK/emcache"
export EM_CACHE="$WORK/emcache" EM_FROZEN_CACHE=0

echo ">> Cloning ClassiCube @ $CC_VERSION"
git clone https://github.com/UnknownShadow200/ClassiCube "$WORK/cc"
git -C "$WORK/cc" checkout "$CC_VERSION"
git -C "$WORK/cc" apply "$HERE/interop-texturepack.patch"

echo ">> Compiling web target"
( cd "$WORK/cc" && make web )

echo ">> Relinking as a MODULARIZE factory at -O2"
OBJS=$(ls "$WORK"/cc/build/web/src/*.o "$WORK"/cc/build/web/src/webclient/*.o)
( cd "$WORK/cc" && emcc -O2 -s WASM=1 -s NO_EXIT_RUNTIME=1 -s ABORTING_MALLOC=0 \
    -s ALLOW_MEMORY_GROWTH=1 -s TOTAL_STACK=256Kb \
    -s MODULARIZE=1 -s EXPORT_NAME=createClassiCube -sEXPORT_ES6=1 -sENVIRONMENT=web,worker \
    --pre-js "$HERE/module-pre.js" \
    -s "EXPORTED_RUNTIME_METHODS=['pauseMainLoop','resumeMainLoop','JSEvents','specialHTMLTargets']" \
    --js-library src/webclient/interop_web.js \
    -o "$HERE/ClassiCube.js" $OBJS )

echo ">> Codemod: findEventTarget → Module.canvas (shadow-DOM canvas lookup)"
node "$HERE/patch-glue.mjs" "$HERE/ClassiCube.js"

cp "$WORK/cc/license.txt" "$HERE/LICENSE"

echo ">> default.zip — ClassiCube's own freely-distributed default texture pack"
echo "   (not rebuilt here; refresh manually from https://www.classicube.net/static/default.zip)"

echo ">> Done. Artifacts:"
sha256sum "$HERE/ClassiCube.js" "$HERE/ClassiCube.wasm" "$HERE/default.zip"
rm -rf "$WORK"

# Emit the worker-host ES module after all engine glue codemods.
bun "${HERE}/../../scripts/vendor-engine-modules.mjs" classicube
