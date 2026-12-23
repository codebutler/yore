#!/usr/bin/env bash
# Build cloudflare/doom-wasm (chocolate-doom via emscripten) and drop
# the artifacts into this directory. Designed to run inside the sibling
# .devcontainer (emscripten/emsdk + autotools); outside the container,
# install emscripten 3.1.74 + autoconf/automake yourself.
#
# Usage:
#   ./build.sh                                  # default build
#   DOOM_WASM_REF=<sha>     ./build.sh
#   DOOM1_WAD_URL=<url>     ./build.sh
#   DOOM1_WAD=/path/to/wad  ./build.sh
#
# DOOM1.WAD is the shareware Episode 1 WAD — id Software freely
# redistributable since 1993. The script looks for it in this order:
#   1. $DOOM1_WAD (explicit path you point at)
#   2. doom1.wad already next to this script
#   3. Fetched from $DOOM1_WAD_URL (defaults to an Internet Archive copy)

set -euo pipefail

# This script lives in the same directory as the artifacts it produces.
VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

DOOM_WASM_REPO="${DOOM_WASM_REPO:-https://github.com/cloudflare/doom-wasm.git}"
DOOM_WASM_REF="${DOOM_WASM_REF:-65e0d3ae2ffa604155eebd96ed40da6567bd08f4}"
# Shareware DOOM1.WAD is freely redistributable. We default to the copy
# vendored in diekmann/wasm-fizzbuzz (educational wasm-DOOM repo, stable
# raw URL). If this 404s in the future, override DOOM1_WAD_URL or drop
# a local copy and pass it via DOOM1_WAD=...
DOOM1_WAD_URL="${DOOM1_WAD_URL:-https://github.com/diekmann/wasm-fizzbuzz/raw/main/doom/linuxdoom-1.10/doom1.wad}"

log() { printf '\033[1;36m[build-doom-wasm]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-doom-wasm]\033[0m %s\n' "$*" >&2; exit 1; }

command -v emcc >/dev/null || die "emcc not on PATH — run inside the .devcontainer or install emscripten."
command -v autoreconf >/dev/null || die "autoreconf missing — install autoconf/automake/libtool."

# ── Step 1: source the WAD ──────────────────────────────────────────────
WAD_SRC=""
if [[ -n "${DOOM1_WAD:-}" ]]; then
  [[ -f "$DOOM1_WAD" ]] || die "DOOM1_WAD=$DOOM1_WAD does not exist"
  WAD_SRC="$DOOM1_WAD"
  log "using WAD from \$DOOM1_WAD: $WAD_SRC"
elif [[ -f "$VENDOR_DIR/doom1.wad" ]]; then
  WAD_SRC="$VENDOR_DIR/doom1.wad"
  log "using existing $VENDOR_DIR/doom1.wad"
else
  WAD_SRC="$VENDOR_DIR/doom1.wad"
  log "fetching DOOM1.WAD from $DOOM1_WAD_URL"
  curl -fL --retry 3 -o "$WAD_SRC" "$DOOM1_WAD_URL" \
    || die "failed to fetch DOOM1.WAD — set DOOM1_WAD_URL or drop the file at $VENDOR_DIR/doom1.wad"
fi

# Sanity-check: shareware WAD is ~4 MB and starts with the magic bytes
# "IWAD". Bail loudly on a bogus file rather than feeding it to the build.
WAD_HEAD=$(head -c 4 "$WAD_SRC")
[[ "$WAD_HEAD" == "IWAD" ]] || die "WAD at $WAD_SRC doesn't start with 'IWAD' — wrong file?"
WAD_BYTES=$(wc -c <"$WAD_SRC" | tr -d ' ')
(( WAD_BYTES > 1000000 )) || die "WAD at $WAD_SRC is suspiciously small ($WAD_BYTES bytes)"
log "WAD ok ($WAD_BYTES bytes)"

# ── Step 2: source the upstream ─────────────────────────────────────────
# If DOOM_WASM_SRC points at an existing source tree (typical for local
# patching), use it directly — DO NOT clone or reset. Otherwise clone
# from $DOOM_WASM_REPO into a tmp build dir.
if [[ -n "${DOOM_WASM_SRC:-}" ]]; then
  [[ -d "$DOOM_WASM_SRC" ]] || die "DOOM_WASM_SRC=$DOOM_WASM_SRC does not exist"
  # When the script runs inside the build container the host path is
  # bind-mounted, so we accept either /workspace/... or a host-style
  # path mapped via the docker -v. The caller is responsible for
  # mounting it correctly.
  BUILD_DIR="$DOOM_WASM_SRC"
  log "using local source tree at $BUILD_DIR"
else
  BUILD_DIR="${TMPDIR:-/tmp}/grid-doom-wasm-build"
  if [[ -d "$BUILD_DIR/.git" ]]; then
    log "refreshing existing clone at $BUILD_DIR"
    git -C "$BUILD_DIR" fetch --quiet origin
    git -C "$BUILD_DIR" reset --hard --quiet "origin/${DOOM_WASM_REF}" 2>/dev/null \
      || git -C "$BUILD_DIR" checkout --quiet "$DOOM_WASM_REF"
  else
    log "cloning $DOOM_WASM_REPO to $BUILD_DIR"
    rm -rf "$BUILD_DIR"
    git clone --quiet "$DOOM_WASM_REPO" "$BUILD_DIR"
    git -C "$BUILD_DIR" checkout --quiet "$DOOM_WASM_REF" 2>/dev/null || true
  fi
fi
BUILD_SHA=$(git -C "$BUILD_DIR" rev-parse HEAD 2>/dev/null || echo "local-uncommitted")
log "building from $BUILD_SHA"

cp "$WAD_SRC" "$BUILD_DIR/src/doom1.wad"
# offthread-proxy.patch names the shell file as ../emshell.html, from whichever
# directory make is compiling in.
for dir in . src textscreen opl pcsound; do
  cp "$VENDOR_DIR/emshell.html" "$BUILD_DIR/$dir/emshell.html"
done
# Autoconf 2.73 would compile this 1990s C as C23, and its builtin probe fails
# because undefined symbols are allowed at link time.
export ac_cv_prog_cc_c23=no ac_cv_c_undeclared_builtin_options="none needed"

# ── Step 2b: configure.ac is owned by the source tree ──────────────────
# When using DOOM_WASM_SRC (local clone), the source tree carries our
# patches verbatim — don't touch configure.ac here. When cloning fresh
# upstream, also leave it alone: upstream's defaults are correct now
# that our doomtype.h patch (typedef int boolean) prevents the
# alignment fault that originally drove us to disable SAFE_HEAP.

# ── Step 2c: patch the emscripten SDL2 port for off-thread audio ────────
# SDL2's emscripten audio reads the AudioContext sample rate with a plain
# EM_ASM_INT, which under -sPROXY_TO_PTHREAD runs on the worker pthread (no
# AudioContext there) and hangs I_InitSound. Make it MAIN_THREAD_EM_ASM_INT.
# The port source lives in the emscripten cache (needs $EM_CACHE set — see the
# writable-cache note in SOURCE.md), not the doom-wasm tree, so we patch it here
# and delete the built lib to force a rebuild from the patched source.
SDL_AUDIO_SRC=$(ls "${EM_CACHE:-/nonexistent}"/ports/sdl2/*/src/audio/emscripten/SDL_emscriptenaudio.c 2>/dev/null | head -n1 || true)
if [[ -n "$SDL_AUDIO_SRC" ]]; then
  if grep -q "this->spec.freq = EM_ASM_INT" "$SDL_AUDIO_SRC"; then
    log "patching emscripten SDL2 port for off-thread audio"
    ( cd "$(dirname "$SDL_AUDIO_SRC")/../../.." && git apply "$VENDOR_DIR/sdl2-audio-pthread.patch" 2>/dev/null ) \
      || sed -i 's/this->spec.freq = EM_ASM_INT(/this->spec.freq = MAIN_THREAD_EM_ASM_INT(/' "$SDL_AUDIO_SRC"
    rm -f "$EM_CACHE"/sysroot/lib/wasm32-emscripten/libSDL2-mt.a "$EM_CACHE"/sysroot/lib/wasm32-emscripten/libSDL2.a
  else
    log "emscripten SDL2 audio port already patched"
  fi
else
  log "WARNING: emscripten SDL2 port source not found (\$EM_CACHE unset?) — off-thread audio will hang. See SOURCE.md."
fi

# ── Step 3: build ───────────────────────────────────────────────────────
log "running upstream build (this can take a couple of minutes the first time)"
# The binary carries debug info (-gsource-map) and SDL's __FILE__ strings: name
# the source tree and the toolchain, not where they sat on this machine. The
# emscripten cache must be a fresh one, or its libraries keep the old names.
EMSCRIPTEN_ROOT="$(cd "$(dirname "$(command -v emcc)")" && pwd -P)"
export EM_COMPILER_WRAPPER="$VENDOR_DIR/../prefix-map-clang.sh"
export PREFIX_MAPS="$(dirname "$(dirname "$EMSCRIPTEN_ROOT")")=/emsdk $(em-config CACHE)=/emscripten/cache $BUILD_DIR=/doom-wasm"
( cd "$BUILD_DIR" && ./scripts/clean.sh 2>/dev/null || true )
( cd "$BUILD_DIR" && ./scripts/build.sh )

# ── Step 4: vendor the artifacts ────────────────────────────────────────
# Upstream emits websockets-doom.{js,wasm} plus the preloaded data file.
# We rename to drop the `websockets-` prefix so engine.js stays agnostic
# to which port we're running.
SRC="$BUILD_DIR/src"
[[ -f "$SRC/websockets-doom.js"   ]] || die "build produced no websockets-doom.js — check upstream build log"
[[ -f "$SRC/websockets-doom.wasm" ]] || die "build produced no websockets-doom.wasm — check upstream build log"

cp "$SRC/websockets-doom.js"   "$VENDOR_DIR/doom.js"
cp "$SRC/websockets-doom.wasm" "$VENDOR_DIR/doom.wasm"

# Off-thread (PROXY_TO_PTHREAD + MODULARIZE) build: bake the glue fixes that
# can't be applied at runtime under MODULARIZE (the glue internals live inside
# the factory closure, not on window) — fake desktop size, shadow-DOM canvas
# lookup, and teardown-safety. Idempotent; aborts the build if a pattern drifts.
if grep -q "createDoomModule" "$VENDOR_DIR/doom.js"; then
  log "applying off-thread glue codemods (patch-offthread-glue.mjs)"
  node "$VENDOR_DIR/patch-offthread-glue.mjs" "$VENDOR_DIR/doom.js" \
    || die "patch-offthread-glue.mjs failed — a glue pattern drifted; update the codemod"
fi
# Some emscripten builds emit a separate .data file for preloaded FS
# contents. Copy it if it exists; engine.js loads the WAD itself, so
# this is informational.
[[ -f "$SRC/websockets-doom.data" ]] && cp "$SRC/websockets-doom.data" "$VENDOR_DIR/doom.data"
# WAD copy: skip if $WAD_SRC already points at the final destination
# (i.e. we sourced it from $VENDOR_DIR/doom1.wad). Otherwise normalize.
if [[ "$WAD_SRC" != "$VENDOR_DIR/doom1.wad" ]]; then
  cp "$WAD_SRC" "$VENDOR_DIR/doom1.wad"
fi

log "vendored to $VENDOR_DIR"
log "done — reload the dev server and open DOOM"

# Generate the importable factory after the normal build/fetch.
bun "${VENDOR_DIR}/../../scripts/vendor-engine-modules.mjs" doom
