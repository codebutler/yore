#!/usr/bin/env bash
# Build PumpkinOS (migueletto/PumpkinOS) as a modularized ES6 WebAssembly module
# with Emscripten pthreads and vendored system + open-source 68k starter PRCs.
#
# Usage:
#   bash vendor/pumpkin/build.sh
#   PUMPKINOS_REF=<sha> bash vendor/pumpkin/build.sh
#   WORK=/path/to/build bash vendor/pumpkin/build.sh

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${WORK:-${TMPDIR:-/tmp}/pc-pumpkin-build}"
mkdir -p "$WORK"

PUMPKINOS_REPO="${PUMPKINOS_REPO:-https://github.com/migueletto/PumpkinOS.git}"
PUMPKINOS_REF="${PUMPKINOS_REF:-e48e0202b8b564121c706d0b942aa9e2ae1d7a7a}"

VEXED_URL="https://sourceforge.net/projects/vexed/files/vexed/2.2/vexed22.zip/download"
EASYCALC_URL="https://sourceforge.net/projects/easycalc/files/EasyCalc/1.25/EasyCalc-1.25.zip/download"

log() { printf '\033[1;36m[build-pumpkin]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-pumpkin]\033[0m %s\n' "$*" >&2; exit 1; }

if ! command -v emcc >/dev/null; then
  if [[ -n "${EMSDK:-}" ]] && [[ -f "$EMSDK/emsdk_env.sh" ]]; then
    # shellcheck disable=SC1091
    source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
  else
    die "emcc not on PATH and \$EMSDK not set"
  fi
fi

EM_CACHE_DIR="${EM_CACHE:-$(em-config CACHE)}"

# ── Step 1: ensure sdl2-mt has the pthread audio sample-rate fix ──────────
if [[ ! -f "$EM_CACHE_DIR/sysroot/lib/wasm32-emscripten/libSDL2-mt.a" ]]; then
  log "building initial emscripten sdl2-mt port"
  embuilder build sdl2-mt
fi
SDL_AUDIO_SRC=$(ls "$EM_CACHE_DIR"/ports/sdl2/*/src/audio/emscripten/SDL_emscriptenaudio.c 2>/dev/null | head -n1 || true)
if [[ -n "$SDL_AUDIO_SRC" ]] && grep -q "this->spec.freq = EM_ASM_INT" "$SDL_AUDIO_SRC"; then
  log "patching SDL2 audio port for pthread audio and rebuilding sdl2-mt"
  python3 - "$SDL_AUDIO_SRC" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p).read()
assert "this->spec.freq = EM_ASM_INT({" in s
open(p, "w").write(s.replace("this->spec.freq = EM_ASM_INT({", "this->spec.freq = MAIN_THREAD_EM_ASM_INT({", 1))
PYEOF
  rm -f "$EM_CACHE_DIR"/sysroot/lib/wasm32-emscripten/libSDL2-mt.a "$EM_CACHE_DIR"/sysroot/lib/wasm32-emscripten/libSDL2.a
  embuilder build sdl2-mt
fi

# ── Step 2: clone PumpkinOS at pinned SHA and apply Yore patch ────────────
SRC="$WORK/PumpkinOS"
if [[ ! -d "$SRC/.git" ]]; then
  log "cloning $PUMPKINOS_REPO to $SRC"
  git clone --quiet "$PUMPKINOS_REPO" "$SRC"
fi
log "checking out $PUMPKINOS_REF"
git -C "$SRC" checkout --force --quiet "$PUMPKINOS_REF"
git -C "$SRC" clean -fd --quiet src/emscripten/vfs/app_install src/Preferences src/Command src/BOOT src/Launcher src/compat 2>/dev/null || true
log "applying emscripten-yore.patch"
git -C "$SRC" apply "$VENDOR_DIR/emscripten-yore.patch"

BUILD_SHA=$(git -C "$SRC" rev-parse HEAD)

# ── Step 3: compile PumpkinOS Emscripten + built-in PRCs ──────────────────
log "building PumpkinOS ($BUILD_SHA)"
make -C "$SRC/src" OSNAME=Emscripten TYPE=release clean >/dev/null 2>&1 || true
make -C "$SRC/src" OSNAME=Emscripten TYPE=release

[[ -f "$SRC/src/emscripten/pumpkin.mjs" ]] || die "missing pumpkin.mjs"
[[ -f "$SRC/src/emscripten/pumpkin.wasm" ]] || die "missing pumpkin.wasm"

cp "$SRC/src/emscripten/pumpkin.mjs" "$VENDOR_DIR/pumpkin.mjs"
cp "$SRC/src/emscripten/pumpkin.wasm" "$VENDOR_DIR/pumpkin.wasm"
node "$VENDOR_DIR/patch-glue.mjs" "$VENDOR_DIR/pumpkin.mjs"
cp "$SRC/LICENSE" "$VENDOR_DIR/LICENSE"

mkdir -p "$VENDOR_DIR/prcs/system" "$VENDOR_DIR/prcs/apps"
for prc in BOOT.prc Launcher.prc Preferences.prc Command.prc CompatDB.prc; do
  [[ -f "$SRC/src/emscripten/vfs/app_install/$prc" ]] || die "missing system PRC: $prc"
  cp "$SRC/src/emscripten/vfs/app_install/$prc" "$VENDOR_DIR/prcs/system/$prc"
done

# ── Step 4: fetch and extract open-source (GPL/LGPL) 68k starter apps ─────
APPS_DL="$WORK/apps"
mkdir -p "$APPS_DL"

fetch_if_missing() {
  local dest="$1" url="$2"
  if [[ ! -s "$dest" ]]; then
    log "downloading $(basename "$dest")"
    curl -fL --retry 3 -o "$dest" "$url"
  fi
}

fetch_if_missing "$APPS_DL/vexed22.zip" "$VEXED_URL"
fetch_if_missing "$APPS_DL/EasyCalc-1.25.zip" "$EASYCALC_URL"

rm -f "$VENDOR_DIR/prcs/apps"/*
unzip -p "$APPS_DL/vexed22.zip" "vexed22/vexed/vexed-hires.prc" > "$VENDOR_DIR/prcs/apps/vexed-hires.prc"
unzip -p "$APPS_DL/vexed22.zip" "vexed22/levels/Classic Levels.pdb" > "$VENDOR_DIR/prcs/apps/Classic Levels.pdb"
unzip -p "$APPS_DL/EasyCalc-1.25.zip" "EasyCalc-1.25/binary/calc_en.prc" > "$VENDOR_DIR/prcs/apps/calc_en.prc"
unzip -p "$APPS_DL/EasyCalc-1.25.zip" "EasyCalc-1.25/binary/MathLib.prc" > "$VENDOR_DIR/prcs/apps/MathLib.prc"

# ── Step 5: write SOURCE.md provenance ────────────────────────────────────
cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored binaries — provenance

Built by \`vendor/pumpkin/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

- Upstream: $PUMPKINOS_REPO
- Ref:      $BUILD_SHA
- License:  GNU GPL v3 (\`LICENSE\`)
- Builder:  $(emcc --version | head -n1)
- Patches:
  - \`emscripten-yore.patch\` — builds \`pumpkin.mjs\` + \`pumpkin.wasm\` as a modularized ES6 pthread build without \`--preload-file\` or \`IDBFS\` (Yore mounts persistent VFSFS at \`/vfs/app_storage\` and \`/vfs/app_card\`), statically links \`Launcher\`, \`Preferences\`, and \`Command\` with creator dispatch in \`pumpkin_launch_sub\`, and exports \`_pumpkin_request_finish\`.
  - \`sdl2-audio-pthread.patch\` — fixes Emscripten SDL2 \`EM_ASM_INT\` sample-rate read on pthreads.
  - \`patch-glue.mjs\` — redirects canvas target lookups to \`Module.canvas\`, guards dead-thread callback proxies, hooks \`onExit\` and \`print\`/\`printErr\`, forces Emscripten 7 \`___syscall_poll\` + synchronous proxied completion (avoiding the pthread mutex/microtask deadlock in \`EventLoop\`), and prepends \`// @ts-nocheck\`.

## Artifacts

- \`pumpkin.mjs\`  ($(wc -c < "$VENDOR_DIR/pumpkin.mjs"  | tr -d ' ') bytes)
- \`pumpkin.wasm\` ($(wc -c < "$VENDOR_DIR/pumpkin.wasm" | tr -d ' ') bytes)
- \`prcs/system/\` — \`BOOT.prc\`, \`Launcher.prc\`, \`Preferences.prc\`, \`Command.prc\`, \`CompatDB.prc\` (built from PumpkinOS GPL v3 sources; classic Palm PIM apps excluded due to PalmSource license)
- \`prcs/apps/\` — open-source 68k starter apps:
  - \`vexed-hires.prc\` + \`Classic Levels.pdb\` — Vexed 2.2 (GPL v2, \`$VEXED_URL\`)
  - \`calc_en.prc\` + \`MathLib.prc\` — EasyCalc 1.25 (GPL v2) + MathLib (LGPL) (\`$EASYCALC_URL\`)

## Reproduce

\`\`\`sh
PUMPKINOS_REF=$BUILD_SHA bash vendor/pumpkin/build.sh
\`\`\`
EOF

log "done — vendored PumpkinOS to $VENDOR_DIR"
ls -lh "$VENDOR_DIR/pumpkin.mjs" "$VENDOR_DIR/pumpkin.wasm" "$VENDOR_DIR/prcs/system/" "$VENDOR_DIR/prcs/apps/"
