#!/usr/bin/env bash
# LEGACY — do not use this to refresh the engine.
# boxedwine.js / boxedwine.wasm now come from `build.sh` (`make jit` on
# master pin e6f66edc). This script still fetches the 26R1 ST *demo zips*
# (ski32) if you need those assets; it will OVERWRITE the JIT wasm if you
# copy boxedwine.js/wasm from the zip. Don't.
set -euo pipefail
cd "$(dirname "$0")"
echo "Use ./build.sh to rebuild the WASM JIT engine." >&2
echo "This fetch.sh only refreshes ski32.zip / readme from 26R1 web zip." >&2
REL="${BOXEDWINE_RELEASE:-26R1.0}"
ZIP_URL="https://github.com/danoon2/Boxedwine/releases/download/${REL}/Boxedwine26R1Web.zip"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Fetching $ZIP_URL …"
curl -sL -o "$TMP/web.zip" "$ZIP_URL"
unzip -qo "$TMP/web.zip" -d "$TMP/out"

cp "$TMP/out/SingleThreaded/boxedwine-shell.js" .
cp "$TMP/out/SingleThreaded/ski32.zip" .
cp "$TMP/out/SingleThreaded/readme.txt" .

curl -sL "https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt" -o LICENSE

echo "Done (did NOT overwrite boxedwine.js/wasm — those are the JIT build)."
ls -lh boxedwine.js boxedwine.wasm ski32.zip

curl -sL "https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt" -o LICENSE

echo "Done. yore-boot.js / SOURCE.md are pc-authored — do not overwrite from upstream."
ls -lh boxedwine.js boxedwine.wasm boxedwine.zip ski32.zip
