#!/usr/bin/env bash
# Vendor the official prebuilt TIC-80 browser build (no compile step —
# nesbox ships an Emscripten build in every release as tic80-*-html.zip)
# plus the bundled community cartridges, all pinned by sha256.
#
# Usage:
#   ./build.sh            # re-download + verify everything
#
# To bump the TIC-80 version: update TIC_VERSION/TIC_ZIP_SHA256 (compute
# the new hash with `sha256sum` after a manual download), re-run, and
# re-verify the app boots. Never hand-edit tic80.js / tic80.wasm.
#
# Cartridges: each entry is name|url|sha256|license|source. Licenses are
# verified against the game's source repo (see SOURCE.md) — only carts
# with an explicit open-source license are bundled. tic80.com serves the
# compiled .tic by content hash, so the URLs are stable snapshots.

set -euo pipefail

VENDOR_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$VENDOR_DIR"

TIC_VERSION="v1.1.2837"
TIC_ZIP="tic80-v1.1-html.zip"
TIC_ZIP_URL="https://github.com/nesbox/TIC-80/releases/download/${TIC_VERSION}/${TIC_ZIP}"
TIC_ZIP_SHA256="66094695859c252a0d8f178afb99336c270d174c483eefbf19ff3c455bfe5750"

# name|url|sha256|license|source-repo
CARTS=(
  "8_bit_panda.tic|https://tic80.com/cart/b88b74e7a6f923251de764d89d6f3507/8_bit_panda.tic|e0d94db2984675ed3669267db2e57b9d602a0a56a9d24fc1e9d9d6009aaeef53|Apache-2.0|https://github.com/btco/panda"
  "wolf_80.tic|https://tic80.com/cart/39bed0f878c8e12546524ea175d67b56/wolf_80.tic|417c35cd0e93acca3b634f951a636cf9b075ec5a6280f2d5de6425bee137f083|MIT|https://github.com/wojciech-graj/Wolf-80"
  "grow_quickly.tic|https://tic80.com/cart/c0d516a377ccdb26ac4b787832da57cb/grow_quickly.tic|00f2a9c00c6894a12beac88da0857b33b5229acd6b2f385467e42497f9ddea74|MIT|https://github.com/cxong/GrowQuickly"
  "nibiruman.tic|https://github.com/tasogare66/nibiruman/raw/dc7ecaa9eaa7c33758d431ce4a4fcada5f238147/tictron.tic|c755d96ced7fe3bd2dd95705a341b4c7fa76ee0981ca8cfc6be07de7d29b3e5d|MIT|https://github.com/tasogare66/nibiruman"
)

# NOTE: every cart must be load+run tested against THIS runtime version
# before bundling — Dunkman (cxong/Dunkman, MIT) was dropped because it
# hard-crashes v1.1.2837 with a wasm memory-access trap.

log() { printf '\033[1;36m[build-tic80]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[build-tic80]\033[0m %s\n' "$*" >&2; exit 1; }

check() { # check <file> <sha256>
  echo "$2  $1" | sha256sum -c --quiet - || die "checksum mismatch: $1"
}

# ── Runtime: official prebuilt browser build ────────────────────────────
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

log "fetching $TIC_ZIP_URL"
curl -fL --retry 3 -o "$TMP/$TIC_ZIP" "$TIC_ZIP_URL" || die "download failed"
check "$TMP/$TIC_ZIP" "$TIC_ZIP_SHA256"

unzip -o -q "$TMP/$TIC_ZIP" -d "$TMP/html"
[[ -f "$TMP/html/tic80.js" && -f "$TMP/html/tic80.wasm" ]] || die "zip layout changed"
cp "$TMP/html/tic80.js" "$TMP/html/tic80.wasm" "$VENDOR_DIR/"
log "tic80.js + tic80.wasm vendored"

# ── Bundled cartridges ──────────────────────────────────────────────────
mkdir -p "$VENDOR_DIR/carts"
for entry in "${CARTS[@]}"; do
  IFS='|' read -r name url sha _license _source <<<"$entry"
  log "fetching cart $name"
  curl -fL --retry 3 -o "$VENDOR_DIR/carts/$name" "$url" || die "cart download failed: $name"
  check "$VENDOR_DIR/carts/$name" "$sha"
done

# ── Provenance ──────────────────────────────────────────────────────────
{
  echo "# TIC-80 — vendored source"
  echo
  echo "- Upstream: https://github.com/nesbox/TIC-80 (MIT — see LICENSE)"
  echo "- Release: ${TIC_VERSION} (official prebuilt browser build, ${TIC_ZIP})"
  echo "- Artifact URL: ${TIC_ZIP_URL}"
  echo "- Artifact sha256: ${TIC_ZIP_SHA256}"
  echo "- Vendored: $(date -u +%Y-%m-%d) by vendor/tic80/build.sh (re-run to refresh)"
  echo
  echo "tic80.js is classic-script Emscripten glue, tic80.wasm the runtime"
  echo "(single-threaded — no pthreads/SharedArrayBuffer, COOP/COEP-safe)."
  echo "Loaded by js/apps/tic80/engine.js via a <script> tag. Never"
  echo "hand-edit either artifact; bump TIC_VERSION + hash and re-run."
  echo
  echo "## Bundled cartridges (carts/)"
  echo
  echo "Community games from tic80.com, bundled only when the game's"
  echo "source repo carries an explicit open-source license:"
  echo
  echo "| Cart | License | Source | Download (pinned by content hash) |"
  echo "| --- | --- | --- | --- |"
  for entry in "${CARTS[@]}"; do
    IFS='|' read -r name url sha license source <<<"$entry"
    echo "| ${name} | ${license} | ${source} | ${url} |"
  done
} >"$VENDOR_DIR/SOURCE.md"
log "SOURCE.md regenerated — done"

# Generate the importable factory after the normal build/fetch.
bun "${VENDOR_DIR}/../../scripts/vendor-engine-modules.mjs" tic80
