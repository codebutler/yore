#!/usr/bin/env bash
# Re-vendor the wine-assembly runtime from the codebutler fork.
# Usage: bash vendor/wine-assembly/fetch.sh
#
# Source of record is the codebutler/wine-assembly fork (NOT the upstream
# author's berrry.app demo — pc never contacts that host). The fork is a git
# repo, so we shallow-clone it and copy the runtime files pc actually vendors
# (host.js + the lib/ subset + the src/*.wat listed by compile-wat.js). Any
# pc-local generic fix belongs UPSTREAM in the fork, not as a patch here; the
# patches/ reapply below stays only for fixes not yet merged into the fork.
set -euo pipefail
cd "$(dirname "$0")"

FORK_URL="${WINE_ASSEMBLY_FORK_URL:-https://github.com/codebutler/wine-assembly}"
FORK_REF="${WINE_ASSEMBLY_FORK_REF:-main}"

LIB_FILES=(
  mem-utils.js dib.js resources-icon.js renderer-input.js renderer.js
  dll-loader.js storage.js filesystem.js hlp-parser.js host-imports.js
  compile-wat.js thread-manager.js vendor/webaudio-tinysynth.js
)

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "Cloning $FORK_URL ($FORK_REF)…"
git clone --depth 1 --branch "$FORK_REF" "$FORK_URL" "$TMP/fork"
SRC="$TMP/fork"

mkdir -p lib/vendor src
cp "$SRC/host.js" host.js
for f in "${LIB_FILES[@]}"; do
  mkdir -p "lib/$(dirname "$f")"
  cp "$SRC/lib/$f" "lib/$f"
done

# The WAT file list is owned by compile-wat.js (WAT_FILES) — read the fork's
# own list so a newly added source file is picked up automatically.
node -e '
  const fs = require("fs");
  const { WAT_FILES } = require("./lib/compile-wat.js");
  fs.writeFileSync(process.env.TMP + "/wat-files.txt", WAT_FILES.join("\n") + "\napi_table.json\n");
' TMP="$TMP"
while read -r f; do
  [ -n "$f" ] || continue
  cp "$SRC/src/$f" "src/$f"
done < "$TMP/wat-files.txt"

# Reapply any pc-local source patches NOT yet merged into the fork. The copy
# above overwrites the WAT/JS with the fork's version, so tracked patches must
# go back on top. See patches/ + SOURCE.md ("pc-local patches"). Patches are
# compiled at runtime by lib/compile-wat.js — no separate wasm rebuild step.
REPO_ROOT="$(git rev-parse --show-toplevel)"
for p in patches/*.patch; do
  [ -e "$p" ] || continue
  echo "Applying $(basename "$p")"
  git -C "$REPO_ROOT" apply "vendor/wine-assembly/$p"
done

echo "Vendored $(grep -o "SOURCE_VERSION = '[0-9]*'" host.js) from fork $FORK_REF. Update SOURCE.md's fetched date/version."
