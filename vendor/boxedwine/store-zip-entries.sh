#!/usr/bin/env bash
# Repack selected regular files with ZIP method 0. BoxedWine can read stored
# entries directly with seek/read; deflated entries go through minizip and a
# seek may require inflating the file again from its start.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 ARCHIVE ENTRY [ENTRY ...]" >&2
  exit 2
fi

ARCHIVE_INPUT="$1"
shift
ARCHIVE_DIR="$(cd "$(dirname "$ARCHIVE_INPUT")" && pwd)"
ARCHIVE="$ARCHIVE_DIR/$(basename "$ARCHIVE_INPUT")"
ENTRIES=("$@")

if [[ ! -f "$ARCHIVE" ]]; then
  echo "error: zip archive not found: $ARCHIVE" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# Extraction first also validates that every requested entry exists before the
# archive is changed.
unzip -q "$ARCHIVE" "${ENTRIES[@]}" -d "$STAGE"
zip -dq "$ARCHIVE" "${ENTRIES[@]}"
(
  cd "$STAGE"
  zip -0yq "$ARCHIVE" "${ENTRIES[@]}"
)

stored_count="$({ unzip -lv "$ARCHIVE" "${ENTRIES[@]}"; } |
  awk '$2 == "Stored" { count++ } END { print count + 0 }')"
if [[ "$stored_count" -ne "${#ENTRIES[@]}" ]]; then
  echo "error: expected ${#ENTRIES[@]} stored entries, found $stored_count" >&2
  exit 1
fi

echo "Stored ${#ENTRIES[@]} direct-read entries in $ARCHIVE"
