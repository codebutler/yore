#!/usr/bin/env bash
# Build libprojectM (the MilkDrop visualizer engine) to a WebGL2 WebAssembly
# module and drop the artifacts (projectm.mjs + projectm.wasm) into this
# directory, alongside our C surface shim.c.
#
# The source is upstream projectM at an exact, pinned commit (tag v4.1.8).
# It is read-only provenance: never open issues, PRs or comments there. A
# change to projectM's own source goes into a codebutler/projectm fork first,
# then this script is pointed at the fork.
#
# Like vendor/wren, this is a standalone Emscripten build; the bun-based
# vendor/build.sh orchestrator skips it (no build.json).
#
# Usage:
#   ./build.sh                               # default: pinned ref below
#   PROJECTM_REF=<sha> ./build.sh
#   PROJECTM_SRC=/path/to/projectm ./build.sh   # a local checkout (submodules
#                                               # initialized), don't clone
#
# Requires emcc + emcmake + cmake on PATH. If emcc isn't there but $EMSDK
# points at an emsdk install, we source its env for you. On macOS with
# Homebrew's emscripten, point EM_CACHE at a writable real path:
#   EM_CACHE=$HOME/.cache/emcache bash vendor/projectm/build.sh

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

PROJECTM_REPO="${PROJECTM_REPO:-https://github.com/projectM-visualizer/projectm.git}"
# v4.1.8 (a lightweight tag on this commit).
PROJECTM_REF="${PROJECTM_REF:-4967dc003e5206d7df3ff447287f7609c47d2343}"

log() { printf '\033[1;36m[build-projectm-wasm]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-projectm-wasm]\033[0m %s\n' "$*" >&2; exit 1; }

# ── Locate the toolchain ────────────────────────────────────────────────
if ! command -v emcc >/dev/null; then
  if [[ -n "${EMSDK:-}" && -f "$EMSDK/emsdk_env.sh" ]]; then
    log "sourcing \$EMSDK/emsdk_env.sh"
    # shellcheck disable=SC1091
    source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
  fi
fi
command -v emcc >/dev/null || die "emcc not on PATH — install Emscripten or set \$EMSDK."
command -v emcmake >/dev/null || die "emcmake not on PATH (it ships with Emscripten)."
command -v cmake >/dev/null || die "cmake not on PATH."

WORK="${TMPDIR:-/tmp}/cb-projectm-build"

# ── Source the upstream ─────────────────────────────────────────────────
if [[ -n "${PROJECTM_SRC:-}" ]]; then
  [[ -d "$PROJECTM_SRC" ]] || die "PROJECTM_SRC=$PROJECTM_SRC does not exist"
  SRC="$(cd "$PROJECTM_SRC" && pwd)"
  log "using local source tree at $SRC"
else
  SRC="$WORK/src"
  if [[ -d "$SRC/.git" ]]; then
    log "refreshing existing clone at $SRC"
    git -C "$SRC" remote set-url origin "$PROJECTM_REPO"
    git -C "$SRC" fetch --quiet origin
  else
    log "cloning $PROJECTM_REPO to $SRC"
    rm -rf "$SRC"
    mkdir -p "$WORK"
    git clone --quiet "$PROJECTM_REPO" "$SRC"
  fi
  git -C "$SRC" checkout --quiet "$PROJECTM_REF"
  # projectm-eval (the expression evaluator) is a git submodule; GLM, SOIL2
  # and hlslparser are in-tree.
  git -C "$SRC" submodule update --quiet --init --recursive
fi
BUILD_SHA=$(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo "local-uncommitted")
EVAL_SHA=$(git -C "$SRC/vendor/projectm-eval" rev-parse HEAD 2>/dev/null || echo "unknown")
log "building projectM $BUILD_SHA (projectm-eval $EVAL_SHA)"

[[ -f "$SRC/vendor/projectm-eval/CMakeLists.txt" ]] \
  || die "vendor/projectm-eval is empty — run 'git submodule update --init' in the checkout"

# ── Configure + build the static libraries ──────────────────────────────
# Under Emscripten projectM's CMake forces static libs, GLES (WebGL2) and its
# own emscripten compile options (exception catching on, and USE_SDL=2 as a
# compile option only — nothing here links SDL). Everything optional is off:
# no playlist library, no tests, no SDL test UI, no docs, no install step,
# and the bundled projectm-eval + GLM instead of system copies.
BUILD="$WORK/build"
rm -rf "$BUILD"
log "configuring in $BUILD"
emcmake cmake -S "$SRC" -B "$BUILD" \
  -DCMAKE_BUILD_TYPE=Release \
  -DENABLE_SYSTEM_PROJECTM_EVAL=OFF \
  -DENABLE_SYSTEM_GLM=OFF \
  -DENABLE_PLAYLIST=OFF \
  -DENABLE_SDL_UI=OFF \
  -DBUILD_TESTING=OFF \
  -DBUILD_DOCS=OFF \
  -DENABLE_INSTALL=OFF \
  -DENABLE_DEBUG_POSTFIX=OFF \
  -DUSE_PTHREADS=OFF \
  >/dev/null
JOBS=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)
log "building libprojectM with $JOBS jobs"
cmake --build "$BUILD" --parallel "$JOBS" >/dev/null

# Every static archive the build produced (libprojectM-4 and the libraries
# it is built from, e.g. projectM_eval); the linker drops what is unused.
LIBS=()
while IFS= read -r lib; do LIBS+=("$lib"); done < <(find "$BUILD" -name '*.a' | sort)
((${#LIBS[@]})) || die "the build produced no static libraries"
log "linking against: ${LIBS[*]#"$BUILD"/}"

# The public headers, plus the generated export/version headers in the
# build tree (projectM-4/projectM_export.h and friends).
INCLUDES=(-I "$SRC/src/api/include")
while IFS= read -r dir; do INCLUDES+=(-I "$dir"); done \
  < <(find "$BUILD" -name 'projectM_export.h' -path '*projectM-4*' -exec dirname {} \; | xargs -n1 dirname | sort -u)

# ── Link ────────────────────────────────────────────────────────────────
# No pthreads (no SharedArrayBuffer needed). The embedder creates the WebGL2
# context and binds it with Module.GL; the module never makes one itself.
# -sNO_DISABLE_EXCEPTION_CATCHING matches how CMake compiled libprojectM: a
# bad preset (or a shader that fails to compile) is a C++ exception projectM
# turns into its "switch failed" callback, which pm_load_preset reports.
EXPORTS=_pm_create,_pm_destroy,_pm_resize,_pm_load_preset,_pm_pcm_u8_mono,_pm_render,_pm_set_soft_cut,_pm_set_texture_path,_malloc,_free
log "compiling shim.c, linking with $(emcc --version | head -n1)"
emcc -O3 "${INCLUDES[@]}" -sNO_DISABLE_EXCEPTION_CATCHING \
  -c "$VENDOR_DIR/shim.c" -o "$BUILD/shim.o"
# em++ links libc++/libc++abi, which libprojectM (C++) needs.
em++ -O3 \
  "$BUILD/shim.o" \
  "${LIBS[@]}" \
  -o "$VENDOR_DIR/projectm.mjs" \
  --no-entry \
  -sMODULARIZE \
  -sEXPORT_ES6 \
  -sEXPORT_NAME=createProjectM \
  -sENVIRONMENT=worker \
  -sMIN_WEBGL_VERSION=2 \
  -sMAX_WEBGL_VERSION=2 \
  -sALLOW_MEMORY_GROWTH \
  -sFILESYSTEM=1 \
  -sNO_DISABLE_EXCEPTION_CATCHING \
  -sEXPORTED_FUNCTIONS=$EXPORTS \
  -sEXPORTED_RUNTIME_METHODS=GL,HEAPU8,stringToUTF8,lengthBytesUTF8,FS

[[ -f "$VENDOR_DIR/projectm.mjs"  ]] || die "build produced no projectm.mjs"
[[ -f "$VENDOR_DIR/projectm.wasm" ]] || die "build produced no projectm.wasm"

# tsc (checkJs) walks files reached via static import; the Emscripten glue is
# not clean checked-JS, so suppress it (the same as vendor/wren/build.sh).
if ! head -n1 "$VENDOR_DIR/projectm.mjs" | grep -q "@ts-nocheck"; then
  { printf '// @ts-nocheck\n'; cat "$VENDOR_DIR/projectm.mjs"; } > "$VENDOR_DIR/projectm.mjs.tmp"
  mv "$VENDOR_DIR/projectm.mjs.tmp" "$VENDOR_DIR/projectm.mjs"
fi

# ── License ─────────────────────────────────────────────────────────────
# Upstream's COPYING is the LGPL notice; LICENSE.txt is the LGPL-2.1 text.
# Ship both, in that order, as COPYING (LICENSE.txt has CRLF line ends; drop
# the CRs so the file matches what git stores).
{ cat "$SRC/COPYING"; printf '\n\n'; cat "$SRC/LICENSE.txt"; } | tr -d '\r' > "$VENDOR_DIR/COPYING"

MJS_BYTES=$(wc -c <"$VENDOR_DIR/projectm.mjs" | tr -d ' ')
WASM_BYTES=$(wc -c <"$VENDOR_DIR/projectm.wasm" | tr -d ' ')
EMCC_VERSION=$(emcc --version | head -n1)

# ── Provenance ──────────────────────────────────────────────────────────
cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored projectM (WebGL2 WebAssembly) — provenance

projectM is the open-source reimplementation of Winamp's MilkDrop visualizer.
This is libprojectM built from source with Emscripten for WebGL2, plus our C
surface \`shim.c\`.

Built by \`vendor/projectm/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit \`projectm.mjs\` / \`projectm.wasm\` — rebuild with
\`EM_CACHE=\$HOME/.cache/emcache bash vendor/projectm/build.sh\`.** \`shim.c\` IS
source: edit it, then rebuild.

The upstream repository is read-only provenance: never open issues, PRs or
comments there. A change to projectM's own source goes into a
\`codebutler/projectm\` fork first, then \`PROJECTM_REPO\`/\`PROJECTM_REF\` point
at the fork.

- Upstream:       $PROJECTM_REPO
- Tag:            v4.1.8
- Commit:         $BUILD_SHA
- projectm-eval:  $EVAL_SHA (git submodule of the commit above)
- Builder:        $EMCC_VERSION

Artifacts:
- shim.c         — the C surface (pm_* below); pc source
- projectm.mjs   ($MJS_BYTES bytes) — Emscripten ES6 glue, default export \`createProjectM(moduleArg?)\`
- projectm.wasm  ($WASM_BYTES bytes) — libprojectM + projectm-eval + shim
- COPYING        — projectM's LGPL notice followed by the GNU LGPL 2.1 text (upstream \`COPYING\` + \`LICENSE.txt\`)

## License (LGPL-2.1)

libprojectM is licensed under the GNU Lesser General Public License, version
2.1 or later (\`COPYING\`). The corresponding source is the upstream commit
above plus \`shim.c\` and \`build.sh\` in this directory, which rebuild these
artifacts exactly; anyone may relink by changing either and re-running it.

## Interface

\`createProjectM(moduleArg?)\` resolves to the module. Every \`pm_*\` call needs
the WebGL2 context current: the embedder makes the context and binds it,

\`\`\`js
const h = Module.GL.registerContext(gl, { majorVersion: 2, minorVersion: 0 });
Module.GL.makeContextCurrent(h);
Module._pm_create(width, height);
\`\`\`

| C function | Behavior |
|---|---|
| \`int pm_create(int width, int height)\` | 0 = ok, nonzero = failure |
| \`void pm_destroy(void)\` | |
| \`void pm_resize(int width, int height)\` | |
| \`int pm_load_preset(const char* utf8, int smooth)\` | preset .milk TEXT; 0 = ok, nonzero = rejected (the old preset keeps running) |
| \`void pm_pcm_u8_mono(const uint8_t* samples, int count)\` | \`projectm_pcm_add_uint8(…, PROJECTM_MONO)\` |
| \`void pm_render(void)\` | |
| \`void pm_set_soft_cut(double seconds)\` | |
| \`void pm_set_texture_path(const char* path)\` | one search path in the module FS; reloads textures |

Also exported: \`_malloc\`, \`_free\`, and the runtime methods \`GL\`, \`HEAPU8\`,
\`stringToUTF8\`, \`lengthBytesUTF8\`, \`FS\`. \`pm_create\` turns projectM's own
switching off (a preset duration of 10^9 s, hard cuts disabled, its
switch-requested callback ignored), so the embedder drives every change.

Notes for embedders:
- \`GL.registerContext\` enables the context's supported extensions by default
  (\`enableExtensionsByDefault\`), so the float colour-buffer extension the
  motion-vector textures need comes with it.
- \`pm_load_preset\` rejects what projectM itself rejects: empty data, a
  preset it cannot parse, expression code that does not compile. A preset
  whose warp/comp shader fails to translate is still accepted (projectM
  carries on with its default shader), as measured in a Chromium worker.
- \`ALLOW_MEMORY_GROWTH\` is on: re-read \`Module.HEAPU8\` after any call that
  may allocate (\`_malloc\`, \`pm_load_preset\`, …); never cache the view.
- \`-sENVIRONMENT=worker\` hard-codes the worker branch (no runtime
  detection), so the glue reads no worker global at load: it finds the wasm
  with \`new URL("projectm.wasm", import.meta.url)\` and touches no DOM, which
  also holds in a Bun worker (no \`location\`, no \`WorkerGlobalScope\`). Nothing
  wider (\`web,worker\`) is needed.
- **Supply the wasm through \`instantiateWasm\`.** By default the glue calls
  \`WebAssembly.instantiateStreaming(fetch(url))\`, which never settles inside
  a Bun 1.4.2 worker (it neither resolves nor rejects, so the
  glue's ArrayBuffer fallback never runs; \`WebAssembly.compileStreaming\`
  hangs the same way, while \`WebAssembly.instantiate(bytes)\` works). This
  glue does not read \`Module.wasmBinary\` (it is not in emcc's default
  \`INCOMING_MODULE_JS_API\`). So an embedder fetches the bytes (or compiles a
  \`WebAssembly.Module\` once) and passes
  \`instantiateWasm(imports, done) { WebAssembly.instantiate(bytes, imports).then((r) => done(r.instance)); return {}; }\`
  — the same path works in a browser worker.

## Build flags

\`\`\`
-O3 -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createProjectM -sENVIRONMENT=worker
-sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sALLOW_MEMORY_GROWTH -sFILESYSTEM=1
-sNO_DISABLE_EXCEPTION_CATCHING
-sEXPORTED_FUNCTIONS=$EXPORTS
-sEXPORTED_RUNTIME_METHODS=GL,HEAPU8,stringToUTF8,lengthBytesUTF8,FS
\`\`\`

No pthreads, so no SharedArrayBuffer. No \`FULL_ES2\`/\`FULL_ES3\` emulation and
no SDL at link. \`-sNO_DISABLE_EXCEPTION_CATCHING\` matches the compile options
projectM's CMake applies: a bad preset is a C++ exception that projectM turns
into its "switch failed" callback, which \`pm_load_preset\` reports.

CMake options: \`ENABLE_SYSTEM_PROJECTM_EVAL=OFF ENABLE_SYSTEM_GLM=OFF
ENABLE_PLAYLIST=OFF ENABLE_SDL_UI=OFF BUILD_TESTING=OFF BUILD_DOCS=OFF
ENABLE_INSTALL=OFF ENABLE_DEBUG_POSTFIX=OFF USE_PTHREADS=OFF\`, Release.

Reproduce:
\`\`\`
EM_CACHE=\$HOME/.cache/emcache PROJECTM_REF=$BUILD_SHA bash vendor/projectm/build.sh
\`\`\`
EOF

log "vendored to $VENDOR_DIR"
log "  projectm.mjs  $MJS_BYTES bytes"
log "  projectm.wasm $WASM_BYTES bytes"
log "done"
