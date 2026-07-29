#!/usr/bin/env bash
# Re-vendor the wine-assembly runtime from the codebutler fork.
# Usage: bash vendor/wine-assembly/fetch.sh
#
# Source of record is the codebutler/wine-assembly fork (NOT the upstream
# author's demo host — pc never contacts that). The fork is a git repo, so we
# shallow-clone it and copy the runtime files pc vendors (host.js + the lib
# subset + the src/*.wat listed by compile-wat.js).
#
# !! PARITY CAVEAT — READ BEFORE RUNNING !!
# The fork's `main` is ahead of the tree currently vendored here, and it does
# NOT yet carry pc's generic Win32 fixes (TreeView items, dialog cbWndExtra /
# SetWindowLong positive offsets, config-panel repaint, ExtTextOut ETO_* flags,
# caret APIs, MapDialogRect, menubar tracking, keyboard state). Running this
# today therefore REGRESSES the shipped PuTTY demo to a mostly-empty dialog
# (verified: the Category tree, both radio groups and every push button
# disappear). Those fixes are generic and are being pushed UP to the fork; once
# the fork carries them, re-vendoring is a clean no-patch swap. Until then this
# script will move you onto an unvalidated tree — check the PuTTY config dialog
# renders in full before committing the result.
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
( cd "$SRC" && node -e '
  const fs = require("fs");
  const { WAT_FILES } = require("./lib/compile-wat.js");
  fs.writeFileSync(process.env.OUT, WAT_FILES.concat("api_table.json").join("\n"));
' ) OUT="$TMP/wat-files.txt"
while read -r f; do
  [ -n "$f" ] || continue
  cp "$SRC/src/$f" "src/$f"
done < "$TMP/wat-files.txt"

# Reapply pc-local source patches — the copy above overwrites the WAT/JS with
# the fork's version, so tracked patches must go back on top. See patches/ +
# SOURCE.md ("pc-local patches"). Patches are compiled at runtime by
# lib/compile-wat.js, so there is no separate wasm rebuild step.
REPO_ROOT="$(git rev-parse --show-toplevel)"
for p in patches/*.patch; do
  [ -e "$p" ] || continue
  echo "Applying $(basename "$p")"
  git -C "$REPO_ROOT" apply "vendor/wine-assembly/$p"
done

echo "Vendored $(grep -o "SOURCE_VERSION = '[0-9]*'" host.js) from fork $FORK_REF. Update SOURCE.md's fetched date/version."
