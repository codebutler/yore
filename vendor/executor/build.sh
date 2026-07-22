#!/usr/bin/env bash
# Build Executor 2000 (autc04/executor — the "Wine of classic Mac OS": a
# 68k Mac Toolbox/QuickDraw reimplementation, no Apple ROM or system software
# needed) as a WebAssembly module, and drop the artifacts into this directory.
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
#      ("clang-emscripten" toolset). The b2-generated CMake configs record the
#      host's 64-bit pointer size, so the variant gates are patched for wasm32.
#   2. SDL2 via emscripten's own port (sdl2-mt). If the port download is
#      blocked (proxied CI), the port cache is seeded from a git clone of
#      libsdl-org/SDL at the pinned release tag.
#   3. executor + submodules cloned at pinned SHAs, our patches applied
#      (see patches/*.patch — wasm endianness for syn68k/PowerCore, node-run
#      codegen tools, emscripten link flags, libc++19 char_traits, wasm
#      exact-signature blitter casts, timer-thread interrupts, the Mac
#      Scrap ↔ pc-clipboard bridge (executor-scrap.patch, issue #659), misc).
#   4. emcmake configure (FRONT_ENDS=sdl2) + ninja. Build-time codegen tools
#      (syngen, powergenerator, map_to_c, mkseedtables…) are themselves wasm,
#      run under node via CMAKE_CROSSCOMPILING_EMULATOR (+NODERAWFS).
#   5. patch-glue.mjs codemods the emitted glue (shadow-DOM canvas lookup),
#      artifacts copied here.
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

# Pinned revisions (autc04/executor @ master 2026-07, + its submodule SHAs)
EXECUTOR_REPO="${EXECUTOR_REPO:-https://github.com/autc04/executor.git}"
EXECUTOR_REF="${EXECUTOR_REF:-27bc5d88d448732e10bd3b988cf71aa329e5571b}"
BOOST_VER=1.86.0
BOOST_URL="https://archives.boost.io/release/${BOOST_VER}/source/boost_${BOOST_VER//./_}.tar.gz"
SDL2_TAG=release-2.32.10   # must match the emscripten sdl2 port's pinned TAG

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
    if ! embuilder build sdl2-mt 2>/dev/null; then
        # Port download blocked (proxied CI): seed the port cache from git.
        echo "   (port download blocked; seeding cache from git clone)"
        PORTS="$(em-config CACHE)/ports"
        rm -rf "$WORK/sdl2-src" "$PORTS/sdl2"
        git clone --depth 1 --branch "$SDL2_TAG" https://github.com/libsdl-org/SDL.git "$WORK/sdl2-src"
        mkdir -p "$PORTS/sdl2/SDL-$SDL2_TAG"
        cp -a "$WORK/sdl2-src/." "$PORTS/sdl2/SDL-$SDL2_TAG/"
        rm -rf "$PORTS/sdl2/SDL-$SDL2_TAG/.git"
        printf 'https://github.com/libsdl-org/SDL/archive/%s.zip\n' "$SDL2_TAG" > "$PORTS/sdl2/.emscripten_url"
        embuilder build sdl2-mt
    fi
fi

# --- 3. executor source at pinned SHAs + patches ---
SRC="$WORK/executor"
if [ ! -d "$SRC" ]; then
    echo "== cloning executor =="
    git clone "$EXECUTOR_REPO" "$SRC"
    cd "$SRC"
    git checkout "$EXECUTOR_REF"
    git submodule update --init --depth 1 syn68k PowerCore multiversal cxmon lmdb lmdbxx cmrc tests/googletest
    echo "== applying patches =="
    git apply "$VENDOR_DIR/patches/executor-main.patch"
    # pc_vfs .finf read/write via POSIX (#711 follow-up): under the pc_vfs
    # bridge, boost fs::ifstream/ofstream of a synthesized .finf sidecar reads
    # zero bytes, so a double-clicked app's Finder type came back 0 and it
    # booted to the Finder instead of launching. Reads/writes the sidecar with
    # POSIX open/read/write (which the bridge intercepts) instead.
    git apply "$VENDOR_DIR/patches/executor-pc-vfs-finf.patch"
    # executor-scrap.patch (issue #659) touches sdl2.cpp/.h + CMakeLists that
    # executor-main.patch also edits, so it MUST apply after it.
    git apply "$VENDOR_DIR/patches/executor-scrap.patch"
    git -C syn68k apply "$VENDOR_DIR/patches/executor-syn68k.patch"
    git -C PowerCore apply "$VENDOR_DIR/patches/executor-powercore.patch"
    git -C multiversal apply "$VENDOR_DIR/patches/executor-multiversal.patch"
    # pc_vfs bridge (#660 Strategy B): the /mac live sync-VFS volume. Added as a
    # source file + CMake edits (see pc_vfs/integrate.py) rather than a
    # patches/*.patch — it introduces a whole new .cpp and the string-edit is
    # more churn-robust than a fixed-context diff.
    echo "== integrating pc_vfs + mactcp bridges =="
    cp "$VENDOR_DIR/pc_vfs/pc_vfs_bridge.cpp" "$SRC/src/wind/pc_vfs_bridge.cpp"
    # MacTCP `.IPP` networking veneer (#711): the second host-socket-seam
    # consumer. Same integration shape as pc_vfs — a source file + CMake/main
    # string-edits registered by integrate.py.
    cp "$VENDOR_DIR/pc_vfs/mactcp_bridge.cpp" "$SRC/src/wind/mactcp_bridge.cpp"
    python3 "$VENDOR_DIR/pc_vfs/integrate.py" "$SRC/src"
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
