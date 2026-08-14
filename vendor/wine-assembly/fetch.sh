#!/usr/bin/env bash
# Re-vendor the wine-assembly runtime from the codebutler fork.
# Usage: bash vendor/wine-assembly/fetch.sh
#
# Source of record is the codebutler/wine-assembly fork (NOT the original
# upstream repo or demo host — pc never contacts either). Copy the runtime from
# the exact reviewed fork commit below so a re-vendor is reproducible.
set -euo pipefail
cd "$(dirname "$0")"

FORK_URL="${WINE_ASSEMBLY_FORK_URL:-https://github.com/codebutler/wine-assembly}"
FORK_REF="${WINE_ASSEMBLY_FORK_REF:-0a5e2958da502aeb0be09d01d4a6450d024aef85}"

LIB_FILES=(
  mem-utils.js dib.js resources-icon.js renderer-input.js renderer.js
  dll-loader.js storage.js filesystem.js hlp-parser.js host-imports.js
  compile-wat.js thread-manager.js vendor/webaudio-tinysynth.js
)

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Fetching $FORK_URL ($FORK_REF)…"
mkdir "$TMP/fork"
git -C "$TMP/fork" init -q
git -C "$TMP/fork" remote add origin "$FORK_URL"
git -C "$TMP/fork" fetch --depth 1 origin "$FORK_REF"
git -C "$TMP/fork" checkout --detach -q FETCH_HEAD
SRC="$TMP/fork"

mkdir -p lib/vendor src
cp "$SRC/host.js" host.js
for f in "${LIB_FILES[@]}"; do
  mkdir -p "lib/$(dirname "$f")"
  cp "$SRC/lib/$f" "lib/$f"
done

# The WAT file list is owned by compile-wat.js (WAT_FILES) — read the fork's
# own list so a newly added source file is picked up automatically.
( cd "$SRC" && OUT="$TMP/wat-files.txt" node -e '
  const fs = require("fs");
  const { WAT_FILES } = require("./lib/compile-wat.js");
  fs.writeFileSync(process.env.OUT, WAT_FILES.concat("api_table.json").join("\n"));
' )
while read -r f; do
  [ -n "$f" ] || continue
  cp "$SRC/src/$f" "src/$f"
done < "$TMP/wat-files.txt"

echo "Vendored $(grep -o "SOURCE_VERSION = '[0-9]*'" host.js) from fork $FORK_REF."
