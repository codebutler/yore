#!/usr/bin/env bash
# Builds the single-file probe executable: a fork Bun relinked with a tiny C
# library, libyore-skia (C++ + Rust), Skia's archives, SDL3, the RTC stack and
# ANGLE, then `bun build --compile` of single.ts with that Bun.
#
#   build-probe.sh <scratch dir>
#
# Inputs (environment):
#   BUN_BUILD    a finished fork-Bun build/release directory (only read)
#   FRAME_CACHE  skia-frame-static's cache with libyore-skia.a, the Rust
#                archive, static SDL3 and the reference dylib. Make it with
#                  SCRIPTC=/usr/bin/false SKIA_FRAME_CACHE=<dir> \
#                    bun scripts/native/scriptc/probes/skia-frame-static/build.mjs <scratch>
#                (steps 1-5 build those; it stops at the scriptc step, which
#                this probe does not need).
#   SKIA_CACHE   the verified Skia cache build.mjs used
#   RTC_BUILD    build-rtc.mjs's <cache>/build (optional; adds libdatachannel)
#   ANGLE_WORK   link-angle.sh's work dir (optional; adds angle-all.o and
#                exports its EGL_*/gl* entry points)
# The last line of stdout is the executable.
set -euo pipefail
SCRATCH="$(mkdir -p "$1" && cd "$1" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
: "${BUN_BUILD:?}" "${FRAME_CACHE:?}" "${SKIA_CACHE:?}"
NM=/opt/homebrew/opt/llvm@23/bin/llvm-nm

xcrun clang -O2 -arch arm64 -mmacosx-version-min=14.0 -c "$HERE/tiny.c" -o "$SCRATCH/tiny.o"
rm -f "$SCRATCH/libbs_tiny.a"
ar rcs "$SCRATCH/libbs_tiny.a" "$SCRATCH/tiny.o"

skia_archives=("$SKIA_CACHE"/skia/out/NativeMetal/*.a)
inputs=("$SCRATCH/libbs_tiny.a" "$FRAME_CACHE/libyore-skia.a"
  "$FRAME_CACHE/yore-native-target/release/libyore_native.a" "${skia_archives[@]}"
  "$FRAME_CACHE/sdl3-static/install/lib/libSDL3.a")

# Exports: the tiny library's three functions, every ys_/yore_/yp_ entry point
# the reference dylib exports that the archives define, and libdatachannel's
# C API when the RTC stack is linked.
printf '_bs_tiny_add\n_bs_tiny_hello\n_bs_tiny_table\n' >"$SCRATCH/exports.txt"
nm -gU "$FRAME_CACHE/dylib/libyore-skia.dylib" | awk '{print $3}' |
  grep -E '^_(ys|yore|yp)_' | sort -u >"$SCRATCH/dylib-entry-points.txt"
"$NM" -gU --defined-only "${inputs[@]}" 2>/dev/null | awk 'NF==3{print $3}' | sort -u >"$SCRATCH/defined.txt"
comm -12 "$SCRATCH/dylib-entry-points.txt" "$SCRATCH/defined.txt" >>"$SCRATCH/exports.txt"
if [[ -n "${RTC_BUILD:-}" ]]; then
  rtc=("$RTC_BUILD/libdatachannel/libdatachannel.a" "$RTC_BUILD/libdatachannel/deps/libjuice/libjuice.a"
    "$RTC_BUILD/libdatachannel/deps/usrsctp/usrsctplib/libusrsctp.a" "$RTC_BUILD/prefix/lib/libmbedtls.a"
    "$RTC_BUILD/prefix/lib/libmbedx509.a" "$RTC_BUILD/prefix/lib/libmbedcrypto.a")
  "$NM" -gU --defined-only "${rtc[0]}" 2>/dev/null | awk 'NF==3 && $3 ~ /^_rtc[A-Z]/ {print $3}' |
    sort -u >>"$SCRATCH/exports.txt"
  inputs+=("${rtc[@]}")
fi
if [[ -n "${ANGLE_WORK:-}" ]]; then
  cat "$ANGLE_WORK/angle-exports.txt" >>"$SCRATCH/exports.txt"
  inputs+=("$ANGLE_WORK/angle-all.o")
fi
for framework in AVFoundation AppKit AudioToolbox Carbon Cocoa CoreAudio CoreFoundation \
  CoreGraphics CoreHaptics CoreMedia CoreServices CoreText CoreVideo ForceFeedback Foundation \
  GameController IOKit IOSurface ImageIO Metal MetalKit PDFKit QuartzCore UniformTypeIdentifiers Vision; do
  inputs+=(-framework "$framework")
done
inputs+=(-lobjc)
nice -n 19 "$HERE/relink.sh" "$BUN_BUILD" "$SCRATCH/bun" "$SCRATCH/exports.txt" -- "${inputs[@]}" >&2

cd "$HERE/../../.."
"$SCRATCH/bun/bun" build --compile "$HERE/single.ts" "$HERE/worker.ts" \
  --outfile "$SCRATCH/yore-single-file-probe" >&2
echo "$SCRATCH/yore-single-file-probe"
