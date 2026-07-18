#!/usr/bin/env bash
# Re-vendor the wine-assembly runtime from the live demo site.
# Usage: bash vendor/wine-assembly/fetch.sh
set -euo pipefail
cd "$(dirname "$0")"

BASE="https://wine-assembly.berrry.app"

LIB_FILES=(
  mem-utils.js dib.js resources-icon.js renderer-input.js renderer.js
  dll-loader.js storage.js filesystem.js hlp-parser.js host-imports.js
  compile-wat.js thread-manager.js vendor/webaudio-tinysynth.js
)

mkdir -p lib/vendor src
curl -sfS "$BASE/host.js" -o host.js
for f in "${LIB_FILES[@]}"; do
  curl -sfS "$BASE/lib/$f" -o "lib/$f"
done

# The WAT file list is owned by compile-wat.js (WAT_FILES) — read the live one
# so a newly added source file is picked up automatically.
node -e '
  const fs = require("fs");
  const { WAT_FILES } = require("./lib/compile-wat.js");
  fs.writeFileSync("/tmp/wat-files.txt", WAT_FILES.join("\n") + "\napi_table.json\n");
'
while read -r f; do
  curl -sfS "$BASE/src/$f" -o "src/$f"
done < /tmp/wat-files.txt

# Reapply pc-local source patches — the curl above overwrites the WAT with
# pristine upstream, so our tracked patches must go back on top. See patches/
# + SOURCE.md ("pc-local patches"). Patches are compiled at runtime by
# lib/compile-wat.js, so there is no separate wasm rebuild step.
REPO_ROOT="$(git rev-parse --show-toplevel)"
for p in patches/*.patch; do
  [ -e "$p" ] || continue
  echo "Applying $(basename "$p")"
  git -C "$REPO_ROOT" apply "vendor/wine-assembly/$p"
done

echo "Vendored $(grep -o "SOURCE_VERSION = '[0-9]*'" host.js). Update SOURCE.md's fetched date/version."
