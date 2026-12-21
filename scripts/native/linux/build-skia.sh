#!/bin/bash
# Builds the pinned Skia as static libraries for Linux (Ganesh over GLES/EGL,
# fontconfig). Runs inside the build container; sources are already in
# $YORE_LINUX_CACHE/skia-cache/skia (in the build volume).
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
cache="${YORE_LINUX_CACHE:-/b}/skia-cache"
out="$cache/skia/out/NativeLinux"
case "$(uname -m)" in aarch64) cpu=arm64 ;; x86_64) cpu=x64 ;; *) echo "unsupported CPU" >&2; exit 1 ;; esac
mkdir -p "$out"
{ cat "$here/vendor/skia/native-linux.gn"; echo "target_cpu = \"$cpu\""; } > "$out/args.gn"
cd "$cache/skia"
gn gen out/NativeLinux
ninja -C out/NativeLinux -j "${JOBS:-6}" skia skparagraph skshaper skunicode_core skunicode_icu svg
ls -la "$out"/*.a
