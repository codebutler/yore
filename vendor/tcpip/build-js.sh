#!/usr/bin/env bash
# Rebuild the patched @tcpip/dhcp dist from upstream TypeScript source.
#
# `@tcpip/dhcp` publishes only a minified `dist/` — we do NOT bun-patch that
# blob. Instead: clone the tagged source, apply readable patches under
# js-patches/, rebuild with tsup, and write the result to dhcp-overlay/.
# vendor/build.sh copies that overlay over node_modules before bundling
# tcpip.mjs. See JS-PATCH.md.
#
# Usage (from repo root or anywhere):
#   bash vendor/tcpip/build-js.sh
# then (if you didn't pass --no-bundle):
#   vendor/tcpip/tcpip.mjs is refreshed automatically.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"          # vendor/tcpip
VENDOR="$(cd "$HERE/.." && pwd)"                               # vendor/
OVERLAY="$HERE/dhcp-overlay"
PATCH_DIR="$HERE/js-patches"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

UPSTREAM_REPO="https://github.com/chipmk/tcpip.js"
# Tag that published @tcpip/dhcp@0.3.0 (matches vendor/package.json).
UPSTREAM_REF="@tcpip/dhcp-v0.3.0"

NO_BUNDLE=0
for arg in "$@"; do
  case "$arg" in
    --no-bundle) NO_BUNDLE=1 ;;
    *) echo "unknown arg: $arg" >&2; exit 2 ;;
  esac
done

echo "[tcpip-js] cloning upstream @ $UPSTREAM_REF"
git -c advice.detachedHead=false clone -q --depth 1 --branch "$UPSTREAM_REF" "$UPSTREAM_REPO" "$WORK/tcpip.js"
PKG="$WORK/tcpip.js/packages/dhcp"

echo "[tcpip-js] applying js-patches"
for p in "$PATCH_DIR"/*.patch; do
  [[ -f "$p" ]] || continue
  echo "[tcpip-js]   $(basename "$p")"
  git -C "$WORK/tcpip.js" apply "$p"
done

echo "[tcpip-js] rewriting workspace:* deps to published versions for a standalone build"
PKG_JSON="$PKG/package.json" node <<'NODE'
const fs = require("fs");
const path = process.env.PKG_JSON;
const pkg = JSON.parse(fs.readFileSync(path, "utf8"));
// Published versions that @tcpip/dhcp@0.3.0 depended on (see its npm metadata).
pkg.dependencies = {
  "@tcpip/transport": "0.1.0",
  "@tcpip/wire": "0.1.4",
};
pkg.devDependencies = {
  tsup: "8.3.5",
  typescript: "5.8.3",
  "@total-typescript/tsconfig": "1.0.4",
};
delete pkg.scripts.prepublishOnly;
fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
NODE

echo "[tcpip-js] installing build deps + building"
(
  cd "$PKG"
  bun install --no-save >/dev/null
  bun run build >/dev/null
)

echo "[tcpip-js] writing overlay → $OVERLAY"
mkdir -p "$OVERLAY"
cp "$PKG/dist/index.js" "$PKG/dist/index.cjs" \
   "$PKG/dist/index.d.ts" "$PKG/dist/index.d.cts" \
   "$PKG/dist/index.js.map" "$PKG/dist/index.cjs.map" \
   "$OVERLAY/"

# Stage into the live node_modules so a follow-up bundle sees the patch.
DEST="$VENDOR/node_modules/@tcpip/dhcp/dist"
if [[ -d "$DEST" ]]; then
  echo "[tcpip-js] installing overlay into $DEST"
  cp "$OVERLAY/"* "$DEST/"
fi

if [[ "$NO_BUNDLE" -eq 0 ]]; then
  echo "[tcpip-js] rebundling vendor/tcpip/tcpip.mjs"
  ( cd "$VENDOR" && bash build.sh tcpip )
fi

echo "[tcpip-js] done — overlay sha256 index.js=$(sha256sum "$OVERLAY/index.js" | cut -c1-16)"
