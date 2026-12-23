#!/bin/bash
# Builds the pinned Skia as static libraries for Linux (Ganesh over GLES/EGL,
# fontconfig), in $YORE_LINUX_CACHE/skia-cache: its sources are fetched there
# at the commits vendor/skia/manifest.json pins, unless they are there.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
cache="${YORE_LINUX_CACHE:-/b}/skia-cache"
out="$cache/skia/out/NativeLinux"
case "$(uname -m)" in aarch64) cpu=arm64 ;; x86_64) cpu=x64 ;; *) echo "unsupported CPU" >&2; exit 1 ;; esac
bun="${YORE_LINUX_BUN:-$(command -v bun || echo "${YORE_LINUX_CACHE:-/b}/bun/bun")}"
[ -f "$cache/skia/BUILD.gn" ] || "$bun" "$here/scripts/native/build-skia-dependencies.mjs" --cache "$cache" --sources --fetch
mkdir -p "$out"
{ cat "$here/vendor/skia/native-linux.gn"; echo "target_cpu = \"$cpu\""; } > "$out/args.new"
cmp -s "$out/args.new" "$out/args.gn" && rm "$out/args.new" || mv "$out/args.new" "$out/args.gn"
cd "$cache/skia"
gn gen out/NativeLinux
ninja -C out/NativeLinux -j "${JOBS:-6}" skia skparagraph skshaper skunicode_core skunicode_icu svg
ls -la "$out"/*.a
