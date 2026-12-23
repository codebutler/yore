#!/usr/bin/env bash
# Build Executor 2000 from the codebutler fork as a WebAssembly module, and
# drop the artifacts into this directory.
#
# Source of record: https://github.com/codebutler/executor (Eric's fork of
# autc04/executor — the "Wine of classic Mac OS"). Generic emulator fixes (including wasm submodule glue) go UP to that
# fork; see .claude/rules/executor.md. pc carries no executor patches —
# only build orchestration + host integration (glue codemod, JS servicers).
#
# Outputs:
#   executor.mjs   — MODULARIZE+EXPORT_ES6 glue; `export default createExecutorModule`
#   executor.wasm  — the engine (68k interpreter + PowerPC + Toolbox + embedded
#                    System/Browser resources via cmrc)
#
# Toolchain: emscripten (emcc on PATH, or $EMSDK set so this script can source
# emsdk_env.sh — NOT installed in the default container, see
# .claude/rules/vendoring.md). Also needs: cmake, ninja, perl, bison, ruby ≥2.1
# (all present in the dev container), plus network for the source downloads.
#
# Pipeline (each step is idempotent, work happens in $WORK):
#   1. boost 1.86 (filesystem + program_options) built with em++ via b2
#   2. SDL2 via emscripten's own port (sdl2-mt)
#   3. clone codebutler/executor at EXECUTOR_REF; run the fork's own
#      scripts/apply-wasm-patches.sh (submodule wasm glue lives IN the fork).
#      pc carries zero executor patches.
#   4. emcmake + ninja; patch-glue.mjs codemods the emitted glue
#
# Usage:  bash vendor/executor/build.sh
#   WORK=/path        override the work dir (default: a sibling of this script)
#   EXECUTOR_REF=<sha> override the pinned executor revision

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${WORK:-$VENDOR_DIR/.build}"
mkdir -p "$WORK"
# The build-time codegen tools (syngen, powergenerator, …) are emitted as
# CommonJS .js and run under node. The default WORK dir sits inside the pc
# repo, where vendor/package.json declares "type":"module" — which would make
# node parse them as ESM ("require is not defined"). Shield the whole tree.
echo '{"type":"commonjs"}' > "$WORK/package.json"

# Pinned revision of the codebutler fork (+ its submodule SHAs)
EXECUTOR_REPO="${EXECUTOR_REPO:-https://github.com/codebutler/executor.git}"
EXECUTOR_REF="${EXECUTOR_REF:-f48f516b732a1ae1fde801291e732b7bc2e5451f}"
BOOST_VER=1.86.0
BOOST_URL="https://archives.boost.io/release/${BOOST_VER}/source/boost_${BOOST_VER//./_}.tar.gz"
SDL2_TAG=release-2.32.10   # pin the source even when emscripten's port TAG differs

# --- emscripten ---
if ! command -v emcc >/dev/null; then
    if [ -n "${EMSDK:-}" ] && [ -f "$EMSDK/emsdk_env.sh" ]; then
        source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
    else
        echo "error: emcc not on PATH and \$EMSDK not set" >&2
        exit 1
    fi
fi
EMSDK_ROOT="$(dirname "$(dirname "$(command -v emcc)")")"
SYSROOT="$(em-config CACHE)/sysroot"
# __FILE__ is in every assertion message: name the source tree, not this machine.
export EM_COMPILER_WRAPPER="$VENDOR_DIR/../prefix-map-clang.sh"
export PREFIX_MAPS="$(em-config CACHE)=/emscripten/cache $WORK=/build"

# --- 1. boost (wasm build via b2) ---
BOOST_PREFIX="$WORK/boost-wasm"
if [ ! -f "$BOOST_PREFIX/lib/libboost_filesystem.a" ]; then
    echo "== building boost $BOOST_VER for wasm =="
    cd "$WORK"
    [ -d "boost_${BOOST_VER//./_}" ] || { curl -sSL -o boost.tar.gz "$BOOST_URL"; tar xzf boost.tar.gz; }
    cd "boost_${BOOST_VER//./_}"
    [ -x b2 ] || ./bootstrap.sh >/dev/null
    cat > user-config.jam <<EOF
using clang : emscripten : $(command -v em++) : <archiver>$(command -v emar) <ranlib>$(command -v emranlib) ;
EOF
    ./b2 --user-config=user-config.jam toolset=clang-emscripten target-os=linux \
        link=static variant=release threading=multi \
        cxxflags="-pthread -fwasm-exceptions" cflags="-pthread" linkflags="-fwasm-exceptions" \
        --with-filesystem --with-program_options --with-headers \
        --prefix="$BOOST_PREFIX" install >/dev/null
    # b2 records the HOST pointer size in the CMake variant files; drop the
    # 32/64-bit gate so find_package accepts the wasm32 build.
    for f in "$BOOST_PREFIX"/lib/cmake/*/libboost_*-variant-static.cmake; do
        python3 - "$f" <<'PYEOF'
import re, sys
f = sys.argv[1]
s = open(f).read()
s2 = re.sub(r'if\(CMAKE_SIZEOF_VOID_P EQUAL 4\)\n.*?\nendif\(\)',
            '# wasm32: pointer-size gate removed by vendor/executor/build.sh', s, flags=re.S)
if s2 != s: open(f, 'w').write(s2)
PYEOF
    done
fi

# --- 2. SDL2 port (sdl2-mt) ---
if [ ! -f "$SYSROOT/lib/wasm32-emscripten/libSDL2-mt.a" ]; then
    echo "== building emscripten sdl2-mt port =="
    SDL_SRC="$WORK/sdl2-$SDL2_TAG-src"
    [ -d "$SDL_SRC" ] || git clone --depth 1 --branch "$SDL2_TAG" https://github.com/libsdl-org/SDL.git "$SDL_SRC"
    # Under PROXY_TO_PTHREAD the audio device opens on a worker, which has no
    # AudioContext to read the sample rate from: ask the page's thread.
    if grep -q "this->spec.freq = EM_ASM_INT" "$SDL_SRC/src/audio/emscripten/SDL_emscriptenaudio.c"; then
        git -C "$SDL_SRC" apply "$VENDOR_DIR/../doom/sdl2-audio-pthread.patch"
    fi
    # Emscripten's SDL port TAG changed after 3.1.74. Its local-port override
    # builds our pinned SDL source without editing the installed toolchain or
    # relying on the port's own archive download.
    EMCC_LOCAL_PORTS="sdl2=$SDL_SRC" embuilder build sdl2-mt
fi

# --- 3. executor source at pinned SHA + fork's wasm submodule script ---
SRC="$WORK/executor"
if [ ! -d "$SRC" ]; then
    echo "== cloning executor =="
    git clone "$EXECUTOR_REPO" "$SRC"
    cd "$SRC"
    git checkout "$EXECUTOR_REF"
    git submodule update --init --depth 1 syn68k PowerCore multiversal cxmon lmdb lmdbxx cmrc tests/googletest
    # Wasm submodule glue lives in the fork (patches/wasm + apply script).
    # pc must not keep a copy — see .claude/rules/executor.md.
    bash "$SRC/scripts/apply-wasm-patches.sh"
fi

# --- 4. configure + build ---
BUILD="$SRC/build-wasm"
mkdir -p "$BUILD"
cd "$BUILD"
if [ ! -f build.ninja ]; then
    emcmake cmake .. -G Ninja \
        -DCMAKE_BUILD_TYPE=Release \
        -DFRONT_ENDS=sdl2 \
        -DBoost_DIR="$BOOST_PREFIX/lib/cmake/Boost-$BOOST_VER" \
        -DCMAKE_PREFIX_PATH="$BOOST_PREFIX" -DCMAKE_FIND_ROOT_PATH="$BOOST_PREFIX" \
        -DBoost_USE_STATIC_LIBS=ON \
        -DSDL2_INCLUDE_DIR="$SYSROOT/include" \
        -DSDL2_LIBRARY="$SYSROOT/lib/wasm32-emscripten/libSDL2-mt.a" \
        -DCMAKE_C_FLAGS="-pthread -fwasm-exceptions" \
        -DCMAKE_CXX_FLAGS="-pthread -fwasm-exceptions"
fi
ninja executor-sdl2

# --- 5. codemod glue + install artifacts ---
cp "$BUILD/executor.mjs" "$VENDOR_DIR/executor.mjs"
cp "$BUILD/executor.wasm" "$VENDOR_DIR/executor.wasm"
node "$VENDOR_DIR/patch-glue.mjs" "$VENDOR_DIR/executor.mjs"
# The ES6 glue resolves the .wasm relative to import.meta.url, so the pair
# just needs to live in the same directory. Nothing else to fix up.

echo "== done =="
ls -la "$VENDOR_DIR/executor.mjs" "$VENDOR_DIR/executor.wasm"
