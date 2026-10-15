#!/usr/bin/env bash
# Build the Wren VM to WebAssembly via Emscripten and drop the artifacts
# (wren.mjs + wren.wasm) into this directory, alongside our embedder shim
# wren_host.c.
#
# The VM source of record is Eric's fork, https://github.com/codebutler/wren
# (see .claude/rules/wren.md). VM changes land there first; this script only
# builds an exact fork commit. Never point it at, or contact, wren-lang/wren.
#
# Like vendor/doom, this is a standalone Emscripten build — the bun-based
# vendor/build.sh orchestrator skips it (no build.json).
#
# Usage:
#   ./build.sh                       # default: pinned ref below
#   WREN_REF=<sha-or-tag> ./build.sh
#   WREN_SRC=/path/to/wren ./build.sh   # use a local checkout, don't clone
#
# Requires emcc on PATH. If it isn't but $EMSDK points at an emsdk install,
# we source its env for you.

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

WREN_REPO="${WREN_REPO:-https://github.com/codebutler/wren.git}"
WREN_REF="${WREN_REF:-716b136f8c46b0c66b95583947af295b331f1234}"

log() { printf '\033[1;36m[build-wren-wasm]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-wren-wasm]\033[0m %s\n' "$*" >&2; exit 1; }

# ── Locate emcc ─────────────────────────────────────────────────────────
if ! command -v emcc >/dev/null; then
  if [[ -n "${EMSDK:-}" && -f "$EMSDK/emsdk_env.sh" ]]; then
    log "sourcing \$EMSDK/emsdk_env.sh"
    # shellcheck disable=SC1091
    source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
  fi
fi
command -v emcc >/dev/null || die "emcc not on PATH — install Emscripten or set \$EMSDK."

# ── Source the upstream ─────────────────────────────────────────────────
if [[ -n "${WREN_SRC:-}" ]]; then
  [[ -d "$WREN_SRC" ]] || die "WREN_SRC=$WREN_SRC does not exist"
  SRC="$WREN_SRC"
  log "using local source tree at $SRC"
else
  SRC="${TMPDIR:-/tmp}/cb-wren-build"
  if [[ -d "$SRC/.git" ]]; then
    log "refreshing existing clone at $SRC"
    git -C "$SRC" remote set-url origin "$WREN_REPO"
    git -C "$SRC" fetch --quiet origin
  else
    log "cloning $WREN_REPO to $SRC"
    rm -rf "$SRC"
    git clone --quiet "$WREN_REPO" "$SRC"
  fi
  git -C "$SRC" checkout --quiet "$WREN_REF"
fi
BUILD_SHA=$(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo "local-uncommitted")
log "building from $BUILD_SHA"

[[ -f "$SRC/src/vm/wren_core.wren.inc" ]] \
  || die "missing src/vm/wren_core.wren.inc — run util/wren_to_c_string.py in the checkout first"

# ── Compile ─────────────────────────────────────────────────────────────
# One translation unit per Wren VM source plus our shim. ASYNCIFY lets the
# `answer`/`wait` foreign methods block the fiber on a JS promise. We malloc
# the source string on the JS side and hand in a pointer, so no FILESYSTEM
# and no async-ccall string-lifetime hazard.
# The debugger surface of wren_host.c (js/wren/debug-engine.ts calls these).
DEBUG_EXPORTS=_wren_debug_enable,_wren_debug_set_offset,_wren_debug_arm,_wren_debug_clear_breakpoints,_wren_debug_add_breakpoint,_wren_debug_frame_count,_wren_debug_frame_line,_wren_debug_frame_module,_wren_debug_frame_function,_wren_debug_variable_count,_wren_debug_variable,_wren_debug_error,_wren_debug_set_line,_wren_debug_interpret,_wren_debug_evaluate,_wren_debug_release_results,_wren_debug_children,_wren_debug_children_count,_wren_debug_stop_on_errors
log "compiling with $(emcc --version | head -n1)"
emcc -O2 \
  -I "$SRC/src/include" -I "$SRC/src/vm" -I "$SRC/src/optional" \
  "$SRC"/src/vm/*.c "$SRC"/src/optional/*.c "$VENDOR_DIR/wren_host.c" \
  -o "$VENDOR_DIR/wren.mjs" \
  --no-entry \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sEXPORT_NAME=createWrenModule \
  -sASYNCIFY=1 \
  -sASYNCIFY_STACK_SIZE=65536 \
  -sENVIRONMENT=web,worker,node \
  -sFILESYSTEM=0 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sSTACK_SIZE=1048576 \
  -sEXPORTED_FUNCTIONS=_wren_vm_new,_wren_vm_interpret,_wren_vm_free,_wren_vm_replace_methods,_wren_vm_replace_detail,_wren_vm_set_random_seed,_wren_watchdog_enable,_malloc,_free,$DEBUG_EXPORTS \
  -sEXPORTED_RUNTIME_METHODS=ccall,UTF8ToString,stringToUTF8,stringToNewUTF8,lengthBytesUTF8

[[ -f "$VENDOR_DIR/wren.mjs"  ]] || die "build produced no wren.mjs"
[[ -f "$VENDOR_DIR/wren.wasm" ]] || die "build produced no wren.wasm"

# tsc (checkJs) walks files reached via static import from js/, and vendor/**
# being in jsconfig's `exclude` does not stop that. The Emscripten glue is not
# clean checked-JS, so suppress it — same trick the bun orchestrator applies
# to its bundles via build.json's tsNoCheck.
if ! head -n1 "$VENDOR_DIR/wren.mjs" | grep -q "@ts-nocheck"; then
  { printf '// @ts-nocheck\n'; cat "$VENDOR_DIR/wren.mjs"; } > "$VENDOR_DIR/wren.mjs.tmp"
  mv "$VENDOR_DIR/wren.mjs.tmp" "$VENDOR_DIR/wren.mjs"
fi

# ── Provenance + license ────────────────────────────────────────────────
cp "$SRC/LICENSE" "$VENDOR_DIR/LICENSE"

cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored Wren VM (WebAssembly) — provenance

The source of record is the codebutler/wren fork. VM changes go there first
(see \`.claude/rules/wren.md\`); never patch the VM here or contact wren-lang/wren.

Built by \`vendor/wren/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

**Do not hand-edit \`wren.mjs\` / \`wren.wasm\` — re-run \`vendor/wren/build.sh\`.**
The embedder shim \`wren_host.c\` IS source — edit it, then rebuild.

- Fork:     $WREN_REPO
- Commit:   $BUILD_SHA
- Ref:      $WREN_REF
- Builder:  $(emcc --version | head -n1)

Artifacts:
- wren_host.c  — embedder shim (foreign-function bridge, module loading and resolution, method replacement, debugger and watchdog surface for js/wren/)
- wren.mjs     ($(wc -c <"$VENDOR_DIR/wren.mjs"  | tr -d ' ') bytes) — Emscripten ES6 glue
- wren.wasm    ($(wc -c <"$VENDOR_DIR/wren.wasm" | tr -d ' ') bytes) — VM + shim
- LICENSE      — Wren (MIT), from the fork

Build flags of note: MODULARIZE + EXPORT_ES6 (default factory \`createWrenModule\`),
ASYNCIFY (blocking \`answer\`/\`wait\`), FILESYSTEM=0, ALLOW_MEMORY_GROWTH.
The \`wren_debug_*\` exports drive the fork's line hook and error hook
(js/wren/debug-engine.ts), and, while a program is stopped, evaluation in a
frame, value expansion, set next statement and hot-swap compiles on the
stopped thread (\`wrenEvaluateInFrame\`, \`wrenGetInstanceField\`,
\`wrenGetMapEntry\`, \`wrenSetFrameLine\`, \`wrenInterpretInHook\`);
\`wren_watchdog_enable\` installs its interrupt hook (js/wren/watchdog.ts).
\`wren_vm_replace_*\` drive \`wrenReplaceMethods\` (\`WrenVM.hotSwap\`, edit and continue);
\`wren_vm_set_random_seed\` drives \`wrenSetRandomSeed\` (\`createVM({ randomSeed })\`).

Reproduce:
\`\`\`
WREN_REF=$BUILD_SHA vendor/wren/build.sh
\`\`\`
EOF

log "vendored to $VENDOR_DIR"
log "  wren.mjs  $(wc -c <"$VENDOR_DIR/wren.mjs"  | tr -d ' ') bytes"
log "  wren.wasm $(wc -c <"$VENDOR_DIR/wren.wasm" | tr -d ' ') bytes"
log "done"
