#!/usr/bin/env bash
# Build upstream ScummVM with Emscripten (sky/queen/lure engines only)
# and drop the artifacts into this directory, plus fetch the freeware
# game data the app bundles.
#
# Usage:
#   ./build.sh                       # default build (tag $SCUMMVM_REF)
#   SCUMMVM_REF=<tag-or-sha> ./build.sh
#
# OFF-THE-MAIN-THREAD build (issue #280). ScummVM's emscripten port is a stock
# single-threaded ASYNCIFY build; we run it inside ONE Web Worker
# (js/apps/scummvm/scummvm-worker.js) rather than PROXY_TO_PTHREAD (which
# promotes its cooperative audio/timer into real pthreads that deadlock on
# mutexes the port treats as no-ops). So this build stays single-threaded but
# adds MODULARIZE (a factory we instantiate in the worker) + a few source
# patches + a glue codemod. See the worker host engine.js + memory.
#
# Upstream's dists/emscripten/build.sh manages its own pinned emsdk (3.1.51).
# NOTE: that emsdk has NO arm64 prebuilt binaries (404). On arm64, stub
# dists/emscripten/emsdk-3.1.51/ to route to a system emcc (≥3.1.69 works) and
# build with EM_CACHE=<writable copy> EM_FROZEN_CACHE=0 — see
# vendor/scummvm/SOURCE.md. On x86_64 the pinned emsdk just works.
#
# Deviations from a stock upstream build, all required:
#   - --disable-seq-midi --disable-timidity --disable-alsa --disable-sndio:
#     upstream configure auto-enables the Unix MIDI drivers for the emscripten
#     host (configure bug); seq.cpp then fails on missing <sys/soundcard.h>.
#   - LDFLAGS: -lidbfs.js (persistent saves at /saves) + MODULARIZE +
#     EXPORT_NAME=createScummVMModule (per-launch worker instance) + -gsource-map
#     (unminified glue + full export names → stable codemod patterns).
#   - EXEEXT .html → .js: Debian emscripten's html-minifier-terser is broken, so
#     any .html link fails. MODULARIZE emits .js anyway.
#   - offthread-worker.patch: skip ScummVM's GL feature probe on emscripten (it
#     spawns a hidden GL window that can't exist off the main thread), force the
#     SurfaceSDL software renderer, and no-op the args-clobbering --pre-js.
#   - patch-worker-glue.mjs: redirect SDL's canvas lookup to Module.canvas and
#     fake the screen/window size reads (a worker has no document/window/screen).

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

SCUMMVM_REPO="${SCUMMVM_REPO:-https://github.com/scummvm/scummvm.git}"
SCUMMVM_REF="${SCUMMVM_REF:-v2.9.1}"
BUILD_DIR="${SCUMMVM_SRC:-${TMPDIR:-/tmp}/pc-scummvm-build}"

log() { printf '\033[1;36m[build-scummvm]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-scummvm]\033[0m %s\n' "$*" >&2; exit 1; }

# ── Step 1: source tree ─────────────────────────────────────────────────
if [[ ! -d "$BUILD_DIR/.git" ]]; then
  log "cloning $SCUMMVM_REPO @ $SCUMMVM_REF to $BUILD_DIR"
  git clone --depth 1 --branch "$SCUMMVM_REF" "$SCUMMVM_REPO" "$BUILD_DIR"
fi
BUILD_SHA=$(git -C "$BUILD_DIR" rev-parse HEAD)
log "building from $BUILD_SHA"

# ── Step 2: apply the off-thread worker source patches ──────────────────
cd "$BUILD_DIR"
git checkout -- backends base dists 2>/dev/null || true   # pristine before re-apply
log "applying offthread-worker.patch"
git apply "$VENDOR_DIR/offthread-worker.patch" \
  || die "offthread-worker.patch failed to apply — rebase it on $SCUMMVM_REF"

# ── Step 3: build (single-threaded ASYNCIFY + MODULARIZE, .js output) ────
export MAKEFLAGS="-j$(nproc)"
# MODULARIZE/EXPORT_NAME + -gsource-map ride on top of configure's own
# emscripten LDFLAGS (which already include ASYNCIFY + memory growth).
export LDFLAGS="-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain -s MODULARIZE=1 -s EXPORT_NAME=createScummVMModule -sEXPORT_ES6=1 -sENVIRONMENT=web,worker -gsource-map"
./dists/emscripten/build.sh configure \
  --disable-all-engines --enable-engine=sky,queen,lure \
  --disable-seq-midi --disable-timidity --disable-alsa --disable-sndio
# Emit .js, not .html (broken html-minifier-terser; MODULARIZE outputs .js).
sed -i 's/^EXEEXT := .*/EXEEXT := .js/' config.mk
./dists/emscripten/build.sh make \
  --disable-all-engines --enable-engine=sky,queen,lure \
  --disable-seq-midi --disable-timidity --disable-alsa --disable-sndio

# ── Step 4: glue codemod (worker-safe canvas/screen lookups) ────────────
log "applying patch-worker-glue.mjs"
node "$VENDOR_DIR/patch-worker-glue.mjs" "$BUILD_DIR/scummvm.js" \
  || die "patch-worker-glue.mjs failed — a glue pattern drifted; update the codemod"

# ── Step 5: vendor the artifacts ────────────────────────────────────────
# MODULARIZE emits scummvm.{js,wasm} in the build root (we skip the dist's
# HTTP-filesystem machinery; the worker preloads /data into MEMFS). engine.js's
# DATA_FILES list must match the data set copied below.
for f in scummvm.js scummvm.wasm; do
  [[ -f "$BUILD_DIR/$f" ]] || die "build produced no $f — check the build log"
  cp "$BUILD_DIR/$f" "$VENDOR_DIR/$f"
done
# build-emscripten/data is produced by the dist step; produce it on its own.
./dists/emscripten/build.sh dist \
  --disable-all-engines --enable-engine=sky,queen,lure \
  --disable-seq-midi --disable-timidity --disable-alsa --disable-sndio || true
DIST="$BUILD_DIR/build-emscripten"
mkdir -p "$VENDOR_DIR/data"
for f in scummclassic.zip scummmodern.zip scummremastered.zip helpdialog.zip gui-icons.dat sky.cpt queen.tbl lure.dat; do
  [[ -f "$DIST/data/$f" ]] || die "dist data missing $f"
  cp "$DIST/data/$f" "$VENDOR_DIR/data/$f"
done
cp "$BUILD_DIR/COPYING" "$VENDOR_DIR/LICENSE"

# ── Step 4: game data (officially-freeware releases from scummvm.org) ──
# Only the engine-relevant data files are kept (no readmes/installers/
# PDF manuals), lowercased so detection inside the wasm's MEMFS is
# byte-exact.
GAMES_BASE="https://downloads.scummvm.org/frs/extras"
TMP_GAMES="$(mktemp -d)"
fetch_zip() { curl -fL --retry 3 -o "$TMP_GAMES/$2" "$GAMES_BASE/$1"; }

mkdir -p "$VENDOR_DIR/games/sky" "$VENDOR_DIR/games/queen" "$VENDOR_DIR/games/lure"

fetch_zip "Beneath%20a%20Steel%20Sky/BASS-Floppy-1.3.zip" bass.zip
unzip -o -j "$TMP_GAMES/bass.zip" sky.dnr sky.dsk -d "$VENDOR_DIR/games/sky"

fetch_zip "Flight%20of%20the%20Amazon%20Queen/FOTAQ_Floppy.zip" fotaq.zip
unzip -o -j "$TMP_GAMES/fotaq.zip" "FOTAQ_Floppy/queen.1" -d "$VENDOR_DIR/games/queen"

fetch_zip "Lure%20of%20the%20Temptress/lure-1.1.zip" lure.zip
unzip -o -j "$TMP_GAMES/lure.zip" "lure/Disk1.vga" "lure/Disk2.vga" "lure/Disk3.vga" "lure/Disk4.vga" \
  -d "$VENDOR_DIR/games/lure"
for f in "$VENDOR_DIR/games/lure/"Disk*.vga; do
  mv "$f" "$(dirname "$f")/$(basename "$f" | tr '[:upper:]' '[:lower:]')"
done
rm -rf "$TMP_GAMES"

# ── Step 5: provenance ──────────────────────────────────────────────────
cat > "$VENDOR_DIR/SOURCE.md" <<EOF
# Vendored binaries — provenance

Built by \`vendor/scummvm/build.sh\` on $(date -u +"%Y-%m-%dT%H:%M:%SZ").

- Upstream: $SCUMMVM_REPO
- Ref:      $SCUMMVM_REF ($BUILD_SHA)
- Builder:  upstream-pinned emsdk 3.1.51 (dists/emscripten/build.sh); on arm64
            stub it to a system emcc ≥3.1.69 (see build.sh header).
- Model:    OFF the main thread — stock single-threaded ASYNCIFY build run in a
            Web Worker (NOT PROXY_TO_PTHREAD). See js/apps/scummvm/.
- Engines:  sky, queen, lure (all others disabled; static, no plugins)
- Patches:  offthread-worker.patch (GL-probe skip + software renderer +
            SurfaceSDL default + pre-js no-op) · patch-worker-glue.mjs
            (worker-safe canvas/screen lookups)
- Extra LDFLAGS: \`-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain
                   -s MODULARIZE=1 -s EXPORT_NAME=createScummVMModule -sEXPORT_ES6=1 -sENVIRONMENT=web,worker -gsource-map\`

Artifacts:
- scummvm.js    ($(wc -c <"$VENDOR_DIR/scummvm.js"   | tr -d ' ') bytes)
- scummvm.wasm  ($(wc -c <"$VENDOR_DIR/scummvm.wasm" | tr -d ' ') bytes)
- data/         (themes + sky.cpt / queen.tbl / lure.dat support files)

Game data (officially freeware, redistributed by scummvm.org):
- games/sky/    — Beneath a Steel Sky (floppy 1.3), Revolution Software
- games/queen/  — Flight of the Amazon Queen (floppy), John Passfield / IBI
- games/lure/   — Lure of the Temptress (VGA 1.1), Revolution Software

Reproduce:
\`\`\`
SCUMMVM_REF=$SCUMMVM_REF vendor/scummvm/build.sh
\`\`\`
EOF

log "vendored to $VENDOR_DIR — done"

# Emit the worker-host ES module after all engine glue codemods.
bun "${VENDOR_DIR}/../../scripts/vendor-engine-modules.mjs" scummvm
