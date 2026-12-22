#!/bin/bash
# Builds Yore's native libraries for iOS and links them into an iOS Bun template: the executable
# `build-app.ts <app> --bun --aot --ios-sim|--ios <template>` compiles an app into. Everything is
# static; bun:ffi reaches the entry points through dlopen(process.execPath).
#
#   SDL3 (static)          the window, Metal view, touches and lifecycle (UIKit backend)
#   Skia (static)          the macOS native configuration (vendor/skia/native.gn), for iOS
#   libyore-skia.a         sdk/platform/native/skia/{bindings,svg}.cc
#   libyore_native.a       sdk/platform/native/yore-native (features input,skia,rtc)
#   WebRTC (static)        libdatachannel, libjuice, usrsctp and Mbed TLS, as scripts/native/build-rtc.mjs
#                          builds them for the macOS host's libyore-rtc.dylib: YoreNet's peers
#   libyore-yoga.a         the pinned Yoga source plus scripts/native/scriptc/yoga/bridge.cpp
#   entry.c                SDL_RunApp as the executable's entry
#
# usage: build-natives.sh --target sim|device --out <dir>
#            --skia <checkout> --sdl-source <SDL3 source> --yoga-source <Yoga source>
#            --bun <bun-ios checkout> --bun-build <its build dir> --rtc-source <dir>
#            [--prebuilt-skia] [--prebuilt-sdl]
#   --skia         a Skia checkout prepared by scripts/native/build-skia-dependencies.mjs (pinned
#                  commit, patches applied, dependencies synced); out/Ios-<target> is built in it.
#   --sdl-source   SDL3 3.4.16's source.
#   --yoga-source  the patched source scripts/native/scriptc/yoga/build-dylib.mjs extracts
#                  (<its output>/yoga-<revision>).
#   --rtc-source   the pinned libdatachannel and Mbed TLS checkouts (vendor/libdatachannel/manifest.json)
#                  as `build-rtc.mjs --fetch` leaves them: <its cache>/src. They are built into <out>/rtc.
#   --bun, --bun-build  the codebutler/bun `bun-ios` checkout and the directory its
#                  `--profile=ios-simulator|ios` build ran in (docs/superpowers/specs/
#                  2026-12-17-bun-ios-phase1.md).
#   --prebuilt-skia  link the archives already in <skia>/out/Ios-<target> and write nothing into the
#                  checkout (no gn gen, no ninja): a relink that leaves a shared Skia build untouched.
#   --prebuilt-sdl   link the SDL3 already installed in <out>/sdl instead of configuring and building it.
# Writes <out>/template (stripped, ad-hoc signed), template.profile and template.linker-map
# (symbolize crashes with the map), and template.stamp.json: the commit and a hash of the native
# sources it was linked from (template-stamp.ts), which build-app.ts and build-ios-desktop.ts compare
# with their checkout before they build. The checkout needs `bun install` (the stamp reads zod).
# Needs Xcode, cmake, ninja, cargo with the aarch64-apple-ios(-sim) targets, and llvm-nm/llvm-strip
# on PATH (Homebrew llvm).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
target="" out="" skia="" sdl_source="" yoga_source="" bun_src="" bun_build="" rtc_source=""
prebuilt_skia=false prebuilt_sdl=false
while (($#)); do
  case "$1" in
    --prebuilt-skia) prebuilt_skia=true; shift; continue ;;
    --prebuilt-sdl) prebuilt_sdl=true; shift; continue ;;
    --target) target="$2" ;;
    --out) out="$2" ;;
    --skia) skia="$2" ;;
    --sdl-source) sdl_source="$2" ;;
    --yoga-source) yoga_source="$2" ;;
    --bun) bun_src="$2" ;;
    --bun-build) bun_build="$2" ;;
    --rtc-source) rtc_source="$2" ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift 2
done
for v in target out skia sdl_source yoga_source bun_src bun_build rtc_source; do
  [[ -n "${!v}" ]] || { echo "missing --${v//_/-}" >&2; exit 2; }
done
case "$target" in
  sim) sdk=iphonesimulator triple=arm64-apple-ios18.0-simulator rust=aarch64-apple-ios-sim \
    profile=ios-simulator simulator=true rtc_target=ios-sim ;;
  device) sdk=iphoneos triple=arm64-apple-ios18.0 rust=aarch64-apple-ios profile=ios simulator=false \
    rtc_target=ios ;;
  *) echo "--target is sim or device" >&2; exit 2 ;;
esac
mkdir -p "$out"
out="$(cd "$out" && pwd)"
case "$out/" in "$repo"/*) echo "--out must be outside the repository" >&2; exit 2 ;; esac
jobs="$(sysctl -n hw.ncpu)"
cc=(xcrun --sdk "$sdk" clang -target "$triple")
cxx=(xcrun --sdk "$sdk" clang++ -target "$triple")
step() { echo "[build-natives] $*" >&2; }

# The sources as they are before anything is compiled; sealed into the stamp after the link, if
# nothing changed meanwhile. A template without a stamp is refused, so a failed link leaves none.
rm -f "$out/template.stamp.json"
bun "$here/template-stamp.ts" snapshot "$out/template.sources.json"

step "entry"
"${cc[@]}" -O2 -c "$here/entry.c" -o "$out/entry.o"
rm -f "$out/libyore-entry.a" && ar rcs "$out/libyore-entry.a" "$out/entry.o"

if $prebuilt_sdl; then
  step "SDL3 (prebuilt, $out/sdl)"
  [[ -f "$out/sdl/lib/libSDL3.a" ]] || { echo "--prebuilt-sdl: no $out/sdl/lib/libSDL3.a" >&2; exit 1; }
else
step "SDL3"
cmake -S "$sdl_source" -B "$out/sdl-build" -G Ninja -DCMAKE_SYSTEM_NAME=iOS \
  -DCMAKE_OSX_SYSROOT="$sdk" -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=18.0 \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$out/sdl" -DSDL_SHARED=OFF -DSDL_STATIC=ON \
  -DSDL_TEST_LIBRARY=OFF -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF -DCMAKE_DISABLE_FIND_PACKAGE_PkgConfig=TRUE >/dev/null
cmake --build "$out/sdl-build" --parallel "$jobs" >/dev/null
cmake --install "$out/sdl-build" >/dev/null
fi

gn_out="out/Ios-$target"
if $prebuilt_skia; then
  step "Skia (prebuilt, out/Ios-$target)"
  compgen -G "$skia/$gn_out/*.a" >/dev/null || { echo "--prebuilt-skia: no archives in $skia/$gn_out" >&2; exit 1; }
else
step "Skia (out/Ios-$target)"
mkdir -p "$skia/$gn_out"
{
  sed 's/^target_os = "mac"/target_os = "ios"/' "$repo/vendor/skia/native.gn"
  echo 'ios_min_target = "18.0"'
  echo "ios_use_simulator = $simulator"
  echo 'skia_ios_use_signing = false'
} >"$skia/$gn_out/args.gn"
grep -q '^target_os = "ios"' "$skia/$gn_out/args.gn" || { echo "native.gn has no target_os line" >&2; exit 1; }
(cd "$skia" && bin/gn gen "$gn_out" >/dev/null)
read -r -a skia_targets < <(python3 -c 'import json,sys; print(" ".join(json.load(open(sys.argv[1]))["targets"]))' \
  "$repo/vendor/skia/manifest.json")
ninja -C "$skia/$gn_out" -j "$jobs" "${skia_targets[@]}" >/dev/null
fi

step "libyore-skia.a"
native="$repo/sdk/platform/native/skia"
for unit in bindings svg; do
  "${cxx[@]}" -std=c++20 -O2 -DNDEBUG -fvisibility=hidden -DSK_GANESH -DSK_METAL \
    -DSK_UNICODE_ICU_IMPLEMENTATION -I"$skia" -c "$native/$unit.cc" -o "$out/$unit.o" &
done
wait
rm -f "$out/libyore-skia.a" && ar rcs "$out/libyore-skia.a" "$out/bindings.o" "$out/svg.o"

step "libyore-yoga.a"
rm -rf "$out/yoga" && mkdir -p "$out/yoga"
units=()
while IFS= read -r unit; do units+=("$unit"); done < <(find "$yoga_source/yoga" -name '*.cpp' | sort)
units+=("$repo/scripts/native/scriptc/yoga/bridge.cpp")
for i in "${!units[@]}"; do
  # The compile flags of scripts/native/scriptc/yoga/build-dylib.mjs (YOGA_COMPILE_FLAGS).
  "${cxx[@]}" -std=c++20 -O2 -fPIC -fexceptions -DNDEBUG -include cfloat -I"$yoga_source" \
    -c "${units[$i]}" -o "$out/yoga/unit-$i.o" &
  if (((i + 1) % jobs == 0)); then wait; fi
done
wait
rm -f "$out/libyore-yoga.a" && ar rcs "$out/libyore-yoga.a" "$out/yoga"/*.o

step "WebRTC ($rtc_target)"
rtc_archives=()
while IFS= read -r archive; do [[ -n "$archive" ]] && rtc_archives+=("$archive"); done < <(
  bun "$repo/scripts/native/build-rtc.mjs" --cache "$out/rtc" --source "$rtc_source" --target "$rtc_target")
((${#rtc_archives[@]})) || { echo "build-rtc.mjs built no archives" >&2; exit 1; }

step "libyore_native.a ($rust)"
(cd "$repo/sdk/platform/native/yore-native" &&
  IPHONEOS_DEPLOYMENT_TARGET=18.0 CARGO_TARGET_DIR="$out/cargo" \
    cargo build --release --locked --no-default-features --features input,skia,rtc --target "$rust" >/dev/null)

step "template"
archives=("$out/libyore-entry.a" "$out/libyore-skia.a" "$out/cargo/$rust/release/libyore_native.a"
  "$skia/$gn_out"/*.a "$out/libyore-yoga.a" "$out/sdl/lib/libSDL3.a" "${rtc_archives[@]}")
# Every default-visibility entry point bun:ffi may reach. A hidden definition is internal to its
# library (bindings.cc's helpers the Rust half calls) and cannot be exported.
{ nm -gUm "${archives[@]}" 2>/dev/null || true; } | awk '$3=="private" {print $5}' | sort -u >"$out/hidden.txt"
llvm-nm -gU --defined-only "${archives[@]}" 2>/dev/null | awk 'NF==3 && ($2=="T") {print $3}' |
  grep -E '^_(ys_|yore_|yp_|YG|SDL_|yrtc_|rtc[A-Z])' | sort -u | comm -23 - "$out/hidden.txt" >"$out/exports.txt"
# The runtime's own entry the app's loop waits through (bun-ios).
echo _us_loop_set_idle_wait_v2 >>"$out/exports.txt"
flags=(-Wl,-e,_ios_entry)
for f in CoreMedia CoreVideo CoreAudio AudioToolbox AVFoundation CoreBluetooth CoreGraphics CoreMotion \
  Foundation GameController Metal OpenGLES QuartzCore UIKit CoreText ImageIO CoreFoundation; do
  flags+=(-framework "$f")
done
flags+=(-weak_framework CoreHaptics -lobjc)
"$here/relink-ios-template.sh" "$bun_src" "$profile" "$bun_build" "$out/template" "$out/exports.txt" \
  "${archives[@]}" -- "${flags[@]}"

step "stamp"
bun "$here/template-stamp.ts" seal "$out/template.sources.json" "$out/template" "$target"
