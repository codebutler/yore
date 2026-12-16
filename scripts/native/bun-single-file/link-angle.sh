#!/usr/bin/env bash
# Prelinks ANGLE into one relocatable object and links angle-static.c to it,
# with no ANGLE dylib.
#
# Usage: link-angle.sh <angle checkout> <gn out dir> <work dir>
#
# gn static_library targets are not complete archives: libGLESv2_static.a holds
# only the entry points. The objects and archives that make up the library are
# the link inputs of libGLESv2.dylib, so this reads them from its ninja rule.
# `ld -r` folds them into <work>/angle-all.o and keeps only libGLESv2's EGL_*
# and gl* entry points external, so ANGLE's private copies of xxhash, zlib and
# abseil cannot collide with another library linked into the same executable
# (Bun defines XXH32 too; Skia brings its own Chromium zlib). libEGL_static's
# egl* forwarders are hidden-visibility, so they are left out; a caller uses
# the EGL_* names. Writes <work>/angle-exports.txt, <work>/angle-all.o and
# <work>/angle-static (the check, run it to see a GLES 3 context on Metal).
set -euo pipefail
ANGLE=$1
OUT=$2
WORK=$(mkdir -p "$3" && cd "$3" && pwd)
HERE=$(cd "$(dirname "$0")" && pwd)

cd "$OUT"
rule=$(grep -m1 '^build ./libGLESv2.dylib' obj/libGLESv2.ninja)
objects=()
archives=()
for word in ${rule%% || *}; do
  case $word in
  *libclang_rt*) ;; # compiler builtins: the final link supplies its own
  *.o) objects+=("$word") ;;
  *.a) archives+=("$word") ;;
  esac
done

# `ld -r` does not search archives, so their members go in as objects.
rm -rf "$WORK/members"
members=()
for i in "${!archives[@]}"; do
  dir="$WORK/members/$i"
  mkdir -p "$dir"
  (cd "$dir" && ar x "$OUT/${archives[$i]}")
  while IFS= read -r member; do members+=("$member"); done < <(find "$dir" -name '*.o' | sort)
done
echo "link-angle: ${#objects[@]} objects and ${#members[@]} archive members" >&2

nm -gm "${objects[@]}" 2>/dev/null |
  awk '/\(__TEXT,__text\) external _(EGL_|gl)[A-Z]/ {print $NF}' | sort -u >"$WORK/angle-exports.txt"
ld -r -arch arm64 -o "$WORK/angle-all.o" "${objects[@]}" "${members[@]}" \
  -exported_symbols_list "$WORK/angle-exports.txt"
echo "link-angle: $(wc -l <"$WORK/angle-exports.txt" | tr -d ' ') entry points exported" >&2

clang -O2 -DANGLE_PRELINKED -c -I"$ANGLE/include" "$HERE/angle-static.c" -o "$WORK/angle-static.o"
clang++ -o "$WORK/angle-static" "$WORK/angle-static.o" "$WORK/angle-all.o" \
  -Wl,-ObjC -Wl,-dead_strip \
  -framework Metal -framework Foundation -framework CoreFoundation -framework CoreGraphics \
  -framework IOKit -framework IOSurface -framework QuartzCore -framework Cocoa
