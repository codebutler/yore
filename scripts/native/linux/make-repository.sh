#!/bin/bash
# Makes a pacman repository of the packages in a folder, not signed yet:
#   make-repository.sh --packages <folder> --out <folder> [--previous <folder>]
#
# <out> then holds the packages that are new and the database `yore` that names
# them. --previous is a folder with the database that is served now (yore.db and
# yore.files): its packages stay in the new one. A file it names is never made
# again, as whoever has fetched it keeps it for good.
#
# It needs no key, and what it makes is not believed: sign-repository.sh compares
# it with what is served.
set -euo pipefail
packages="" out="" previous=""
while [ $# -gt 0 ]; do
  case $1 in
    --packages) packages=$2 ;;
    --out) out=$2 ;;
    --previous) previous=$2 ;;
    *) echo "make-repository.sh: what is $1?" >&2; exit 64 ;;
  esac
  shift 2
done
[ -d "$packages" ] && [ -n "$out" ] || { sed -n '2,3p' "$0" >&2; exit 64; }
mkdir -p "$out"
[ -z "$(ls -A "$out")" ] || { echo "$out is not empty" >&2; exit 73; }

served=""
if [ -n "$previous" ]; then
  # Under the names repo-add works on.
  for part in db files; do
    [ -f "$previous/yore.$part" ] || { echo "$previous has no yore.$part" >&2; exit 66; }
    cp "$previous/yore.$part" "$out/yore.$part.tar.gz"
  done
  served="$(bsdtar -xOf "$out/yore.db.tar.gz" '*/desc' | grep -A1 '^%FILENAME%$' || true)"
fi

added=()
for file in "$packages"/*.pkg.tar.*; do
  [ -f "$file" ] && [ "${file%.sig}" = "$file" ] || continue
  name="$(basename "$file")"
  if grep -qxF "$name" <<< "$served"; then
    echo "$name is served already, and stays as it is"
    continue
  fi
  cp "$file" "$out/"
  added+=("$name")
done
[ ${#added[@]} -gt 0 ] || { echo "No package is new" >&2; exit 65; }
cd "$out"
repo-add --quiet yore.db.tar.gz "${added[@]}"
for part in db files; do
  rm -f "yore.$part" "yore.$part.tar.gz.old"
  mv "yore.$part.tar.gz" "yore.$part"
done
ls -l
