#!/usr/bin/env bash
# Refresh BoxedWine web artifacts from the pinned GitHub release.
set -euo pipefail
cd "$(dirname "$0")"
REL="${BOXEDWINE_RELEASE:-26R1.0}"
ZIP_URL="https://github.com/danoon2/Boxedwine/releases/download/${REL}/Boxedwine26R1Web.zip"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Fetching $ZIP_URL …"
curl -sL -o "$TMP/web.zip" "$ZIP_URL"
unzip -qo "$TMP/web.zip" -d "$TMP/out"

# Single-threaded build + Wine6 FS (paired in the ST bundle).
cp "$TMP/out/SingleThreaded/boxedwine.js" .
cp "$TMP/out/SingleThreaded/boxedwine.wasm" .
cp "$TMP/out/SingleThreaded/boxedwine-shell.js" .
cp "$TMP/out/SingleThreaded/boxedwine.zip" .
cp "$TMP/out/SingleThreaded/ski32.zip" .
cp "$TMP/out/SingleThreaded/readme.txt" .

curl -sL "https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt" -o LICENSE

echo "Done. pc-boot.js / SOURCE.md are pc-authored — do not overwrite from upstream."
ls -lh boxedwine.js boxedwine.wasm boxedwine.zip ski32.zip
