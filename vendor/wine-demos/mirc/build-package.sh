#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-$ROOT/../../boxedwine/mirc.zip}"
OUT_DIR="$(dirname "$OUT")"
mkdir -p "$OUT_DIR"
OUT="$(cd "$OUT_DIR" && pwd)/$(basename "$OUT")"

rm -f "$OUT"
(
  cd "$ROOT"
  zip -9q "$OUT" \
    mirc.ini \
    servers.ini \
    urls.ini \
    mirc.chm \
    scripts/aliases.ini \
    scripts/popups.ini \
    mirc.exe
)

# The PE loader seeks throughout the executable. Keeping mirc.exe deflated
# forces BoxedWine/minizip to repeatedly reinflate it; method 0 uses the
# emulator's direct pread-style path instead.
bash "$ROOT/../../boxedwine/store-zip-entries.sh" "$OUT" mirc.exe
ls -lh "$OUT"
