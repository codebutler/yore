#!/usr/bin/env bash
# Build AfterTalk's WebAssembly embed (AppleTalk + AFP server, a WASI
# reactor) and drop the one artifact, aftertalk.wasm, into this directory.
# There is no JavaScript glue: sdk/system/appletalk/internal/wasm.ts (typed
# TypeScript) loads the module and implements its imports.
#
# The source of record is Eric's repository (see .claude/rules/appletalk.md).
# Engine fixes land there first; this script only builds an exact commit.
# The source's own Embed/build.sh does the build, `wasm-opt -Oz` and its
# station proofs (two-station, four-station, server ops, client ops); this
# script pins the commit and copies the result.
#
# NOTE: the source repository is PRIVATE until it is renamed
# (codebutler/ClassicShare → codebutler/AfterTalk) and published, so this
# build only works for someone with access to it. When it is renamed, change
# AFTERTALK_REPO; the pinned commit stays valid.
#
# Usage:
#   ./build.sh                               # pinned ref below
#   AFTERTALK_REF=<sha> ./build.sh
#   AFTERTALK_SRC=/path/to/checkout ./build.sh   # build a local checkout
#
# Needs what the source's Embed/README.md lists: the swift.org Swift 6.4.2
# toolchain (Xcode's cannot link wasm) with the swift-6.4.2-RELEASE_wasm SDK
# installed, Node 22+ and binaryen's wasm-opt (on PATH, or WASM_OPT=…).
# SWIFT_SDKS_PATH points SwiftPM at a non-default SDK directory; SWIFTPM_FLAGS
# passes extra flags (e.g. --disable-sandbox inside another sandbox).

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

# Private pending the rename to codebutler/AfterTalk (see above).
AFTERTALK_REPO="${AFTERTALK_REPO:-https://github.com/codebutler/ClassicShare.git}"
AFTERTALK_REF="${AFTERTALK_REF:-35fc66c5d84a0046f8363f1659418284c98176cf}"

log() { printf '\033[1;36m[build-aftertalk]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-aftertalk]\033[0m %s\n' "$*" >&2; exit 1; }

command -v swift >/dev/null || die "swift not on PATH (swift.org Swift 6.4.2 toolchain)"
command -v node >/dev/null || die "node not on PATH (Node 22+ runs the station proofs)"

if [[ -n "${AFTERTALK_SRC:-}" ]]; then
  [[ -d "$AFTERTALK_SRC" ]] || die "AFTERTALK_SRC=$AFTERTALK_SRC does not exist"
  SRC="$AFTERTALK_SRC"
  log "using local source tree at $SRC"
else
  SRC="${TMPDIR:-/tmp}/cb-aftertalk-build"
  if [[ -d "$SRC/.git" ]]; then
    log "refreshing existing clone at $SRC"
    git -C "$SRC" remote set-url origin "$AFTERTALK_REPO"
    git -C "$SRC" fetch --quiet origin
  else
    log "cloning $AFTERTALK_REPO to $SRC"
    rm -rf "$SRC"
    git clone --quiet "$AFTERTALK_REPO" "$SRC"
  fi
  git -C "$SRC" checkout --quiet "$AFTERTALK_REF"
fi
COMMIT="$(git -C "$SRC" rev-parse HEAD)"
log "building $COMMIT"

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
# Builds, shrinks with wasm-opt -Oz, reports sizes and runs the proof.
(cd "$SRC" && Embed/build.sh "$OUT")

cp "$OUT/AfterTalkEmbed.wasm" "$VENDOR_DIR/aftertalk.wasm"
BYTES=$(wc -c < "$VENDOR_DIR/aftertalk.wasm" | tr -d ' ')
SHA=$(shasum -a 256 "$VENDOR_DIR/aftertalk.wasm" | cut -d' ' -f1)
log "aftertalk.wasm: $BYTES bytes, sha256 $SHA, from $COMMIT"
log "update SOURCE.md's commit, size and sha256, then run: bun test sdk/system/appletalk"
