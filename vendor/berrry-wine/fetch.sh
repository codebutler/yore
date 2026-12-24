#!/usr/bin/env bash
# Re-vendor the berrry-wine runtime from the codebutler fork.
# Usage: bash vendor/berrry-wine/fetch.sh
#
# Source of record is the codebutler/berrry-wine fork (NOT the original
# upstream repo or demo host — pc never contacts either). Copy the runtime from
# the exact reviewed fork commit below so a re-vendor is reproducible.
#
# Upstream compiles its WAT with the WATX compiler (region-symbolic operands,
# `(include …)` manifests) which pc's old runtime WAT→wasm path cannot build,
# so the engine ships PREBUILT: this script runs the fork's own
# tools/build-compile-wat.js (Node only, no npm packages) and vendors the two
# artifacts it produces. lib/region-map.generated.js MUST come from the same
# commit — host.js refuses a wasm whose region-layout hash differs.
set -euo pipefail
cd "$(dirname "$0")"

FORK_URL="${BERRRY_WINE_FORK_URL:-https://github.com/codebutler/berrry-wine}"
FORK_REF="34ebef4ddf76626178023b0237e226b48309c7a8"

# The classic scripts the worker importScripts, in load order
# (apps/berrrywine/wine-common.ts RUNTIME_SCRIPTS mirrors this list), plus
# hlp-parser.js, which pc's own .hlp tests import.
LIB_FILES=(
  region-map.generated.js mem-utils.js dib.js gdi-surface.js surface.js
  resources-icon.js renderer-input.js presentation-filter.js renderer.js
  dll-registry.js byte-provider.js app-files.js pe.js process-boot.js
  ne-load-error.js ne-image.js ne-invoke.js ne-lifecycle.js ne-sources.js
  ne-guest-bridge.js dll-loader.js
  storage.js filesystem.js font-substitutions.js host-audio.js host-window.js
  gpu-backend.js gpu-stream.generated.js gpu-stream.js gpu-stream-doorbell.js
  d3d9-shader.js d3d-shader-ir.js render-clear.js d3d-command-stream.js
  render-worker.js d3d-geometry-batches.js d3d9-software-backend.js
  gpu-stream-webgl.js gpu-stream-software.js gpu-stream-host.js d3dim-host.js
  gl-command-stream.js
  worker-imports.js vfs-seed.js shared-heap.js host-imports.js thread-manager.js
  hlp-parser.js
)
# Third-party libraries the engine looks up by global name: TinySynth, the
# General MIDI synthesizer MIDI output plays through (without it the engine
# falls back to plain oscillators).
VENDOR_LIB_FILES=(webaudio-tinysynth.js)
# The shared render Worker the GPU stream (Direct3D, OpenGL, Glide) draws in,
# the adapters it importScripts by name, and the host-import signatures its
# manager fetches.
RENDER_FILES=(
  d3d-render-worker.js gpu-stream-render-worker.js d3dim-render-worker.js
  host-import-sigs.generated.json
)
# Stock bitmap fonts init() mounts (required) plus the open scalable-font
# substitutes it mounts through lib/font-substitutions.js, with their licenses.
FONT_FILES=(
  System.fon MSSansSerif.fon Fixedsys.fon Courier.fon Terminal.fon
  SmallFonts.fon Tahoma.fon TahomaBold.fon
  substitutions.json README.md ANAKRON-OFL.txt Wine-LGPL-2.1.txt
  liberation/LICENSE liberation/AUTHORS comic-relief/OFL.txt
)

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Fetching $FORK_URL ($FORK_REF)…"
mkdir "$TMP/fork"
git -C "$TMP/fork" init -q
git -C "$TMP/fork" remote add origin "$FORK_URL"
git -C "$TMP/fork" fetch -q --depth 1 origin "$FORK_REF"
git -C "$TMP/fork" checkout --detach -q FETCH_HEAD
SRC="$TMP/fork"

echo "Building the engine (tools/build-compile-wat.js)…"
( cd "$SRC" && node tools/build-compile-wat.js --out="$TMP/wine-assembly.wasm" >/dev/null )

rm -rf lib src build fonts icons
mkdir -p lib/vendor build src fonts/subset fonts/liberation fonts/comic-relief icons/system
cp "$SRC/host.js" host.js
cp "$SRC/LICENSE" LICENSE
for f in "${LIB_FILES[@]}" "${RENDER_FILES[@]}"; do cp "$SRC/lib/$f" "lib/$f"; done
for f in "${VENDOR_LIB_FILES[@]}"; do cp "$SRC/lib/vendor/$f" "lib/vendor/$f"; done
cp "$TMP/wine-assembly.wasm" build/wine-assembly.wasm
cp "$TMP/wine-assembly.compat.wasm" build/wine-assembly.compat.wasm
cp "$SRC/src/api_table.json" src/api_table.json
for f in "${FONT_FILES[@]}"; do cp "$SRC/fonts/$f" "fonts/$f"; done
cp "$SRC"/fonts/subset/* fonts/subset/
# Stock icons (LoadIcon(NULL, IDI_*)) init() mounts, with their provenance.
cp "$SRC"/icons/system/*.ico "$SRC"/icons/system/UPSTREAM.md icons/system/

echo "Vendored fork $FORK_REF ($(git -C "$SRC" log -1 --format='%ci %s' | cut -c1-80))."
