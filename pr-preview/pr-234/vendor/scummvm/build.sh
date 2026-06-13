#!/usr/bin/env bash
# Build upstream ScummVM with Emscripten (sky/queen/lure engines only)
# and drop the artifacts into this directory, plus fetch the freeware
# game data the app bundles.
#
# Usage:
#   ./build.sh                       # default build (tag $SCUMMVM_REF)
#   SCUMMVM_REF=<tag-or-sha> ./build.sh
#
# Upstream's dists/emscripten/build.sh manages its own pinned emsdk
# (3.1.51) inside the source tree, so no system emscripten is needed —
# just bash, git, curl, unzip, python3, and a C++-build-capable host.
#
# Two deviations from a stock upstream build, both required:
#   - --disable-seq-midi --disable-timidity --disable-alsa
#     --disable-sndio: upstream configure auto-enables the Unix MIDI
#     drivers for the emscripten host (configure bug); seq.cpp then
#     fails on the missing <sys/soundcard.h>.
#   - LDFLAGS="-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain":
#     IDBFS for persistent saves (the app mounts it at /saves) and
#     callMain because the upstream --pre-js clobbers Module.arguments,
#     so the app boots with noInitialRun + callMain(args).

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

# ── Step 2: build (engine-slimmed, static, IDBFS-linked) ────────────────
cd "$BUILD_DIR"
export MAKEFLAGS="-j$(nproc)"
export LDFLAGS="-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain"
./dists/emscripten/build.sh configure make dist \
  --disable-all-engines --enable-engine=sky,queen,lure \
  --disable-seq-midi --disable-timidity --disable-alsa --disable-sndio

# ── Step 3: vendor the artifacts ────────────────────────────────────────
# The dist serves /data over a custom HTTP filesystem; we skip that
# machinery (the app preloads into MEMFS) and vendor only the files the
# three engines + the GUI theme need. engine.js's DATA_FILES list (with
# baked byte counts for the progress bar) must match this set.
DIST="$BUILD_DIR/build-emscripten"
for f in scummvm.js scummvm.wasm; do
  [[ -f "$DIST/$f" ]] || die "build produced no $f — check the build log"
  cp "$DIST/$f" "$VENDOR_DIR/$f"
done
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
- Builder:  upstream-pinned emsdk 3.1.51 (dists/emscripten/build.sh)
- Engines:  sky, queen, lure (all others disabled; static, no plugins)
- Extra LDFLAGS: \`-lidbfs.js -sEXPORTED_RUNTIME_METHODS=FS,callMain\`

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
