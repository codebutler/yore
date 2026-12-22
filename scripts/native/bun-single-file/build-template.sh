#!/bin/bash
# Builds Yore's native libraries for macOS and links them into a fork-Bun template: the runtime
# `build-app.ts <app> --bun --single <template>` and build-single-desktop.ts compile a single-file
# executable from. Everything is static; bun:ffi reaches the entry points through
# dlopen(process.execPath), so the executable carries no dylib and no resource folder.
#
#   SDL3 (static)        windows, input, sound (Cocoa backend)
#   Skia                 the prebuilt macOS native configuration (vendor/skia/native.gn), only read
#   libyore-skia.a       sdk/platform/native/skia/{bindings,svg}.cc
#   libyore_native.a     sdk/platform/native/yore-native, every macOS feature (rtc and webgl too)
#   libyore-yoga.a       the pinned Yoga source plus scripts/native/scriptc/yoga/bridge.cpp
#   RTC                  build-rtc.mjs's libdatachannel, libjuice, usrsctp and Mbed TLS archives
#   ANGLE                link-angle.sh's angle-all.o (only libGLESv2's EGL_*/gl* names external)
#
# usage: build-template.sh --out <dir> --skia <checkout> --skia-out <its out dir with the .a files>
#            --sdl-source <SDL3 source> --yoga-source <Yoga source> --rtc <build-rtc.mjs cache>
#            --angle <angle-all.o work dir> --bun <codebutler/bun checkout> --bun-build <build dir>
#   --rtc         a cache build-rtc.mjs has built (its build/ holds the archives).
#   --angle       link-angle.sh's work dir (angle-all.o, angle-exports.txt).
#   --bun         a checkout of codebutler/bun at BUN_REF (or a descendant): the fork's `bun-ios`
#                 branch with codebutler/bun#3 (--link-inputs, --exports-file, --keep-unwind,
#                 --remap-paths, and the bundler's empty-[ext] naming the embedded assets rely on).
#   --bun-build   the directory `scripts/build.ts --profile=release` ran in; the template is a relink
#                 there, with this script's archives as `--link-inputs`.
# Every compile maps this machine's paths away (-ffile-prefix-map, --remap-path-prefix), so the
# executable names no build directory. Writes <out>/template, <out>/exports.txt, <out>/link.rsp and
# <out>/Info.plist (embedded in the template's __TEXT,__info_plist: camera and microphone prompts).
# Needs Xcode, cmake, ninja, cargo and llvm-nm (Homebrew llvm) on PATH. JOBS bounds the parallelism.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
out="" skia="" skia_out="" sdl_source="" yoga_source="" rtc="" angle="" bun_src="" bun_build=""
while (($#)); do
  case "$1" in
    --out) out="$2" ;;
    --skia) skia="$2" ;;
    --skia-out) skia_out="$2" ;;
    --sdl-source) sdl_source="$2" ;;
    --yoga-source) yoga_source="$2" ;;
    --rtc) rtc="$2" ;;
    --angle) angle="$2" ;;
    --bun) bun_src="$2" ;;
    --bun-build) bun_build="$2" ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift 2
done
for v in out skia skia_out sdl_source yoga_source rtc angle bun_src bun_build; do
  [[ -n "${!v}" ]] || { echo "missing --${v//_/-}" >&2; exit 2; }
done
# codebutler/bun#3 merged into bun-ios.
BUN_REF=623741ebadcdb3f3caa996190515e0a1e37e9df2
git -C "$bun_src" merge-base --is-ancestor "$BUN_REF" HEAD 2>/dev/null ||
  { echo "--bun $bun_src does not contain codebutler/bun $BUN_REF" >&2; exit 2; }
mkdir -p "$out"
out="$(cd "$out" && pwd)"
case "$out/" in "$repo"/*) echo "--out must be outside the repository" >&2; exit 2 ;; esac
jobs="${JOBS:-$(sysctl -n hw.ncpu)}"
target=arm64-apple-macos14.0
maps=(-ffile-prefix-map="$repo"=. -ffile-prefix-map="$skia"=skia -ffile-prefix-map="$sdl_source"=sdl
  -ffile-prefix-map="$yoga_source"=yoga -ffile-prefix-map="$out"=build)
cc=(xcrun clang -target "$target" "${maps[@]}")
cxx=(xcrun clang++ -target "$target" "${maps[@]}")
step() { echo "[build-template] $*" >&2; }

step "SDL3"
cmake -S "$sdl_source" -B "$out/sdl-build" -G Ninja -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$out/sdl" \
  -DCMAKE_C_FLAGS="${maps[*]}" -DCMAKE_OBJC_FLAGS="${maps[*]}" -DSDL_SHARED=OFF -DSDL_STATIC=ON \
  -DSDL_TEST_LIBRARY=OFF -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF -DCMAKE_DISABLE_FIND_PACKAGE_PkgConfig=TRUE >/dev/null
cmake --build "$out/sdl-build" --parallel "$jobs" >/dev/null
cmake --install "$out/sdl-build" >/dev/null

step "libyore-skia.a"
native="$repo/sdk/platform/native/skia"
for unit in bindings svg; do
  # The compile flags of scripts/native/build-skia-ffi.mjs.
  "${cxx[@]}" -std=c++20 -O2 -DNDEBUG -fPIC -fvisibility=hidden -DSK_GANESH -DSK_METAL \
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

step "libyore_native.a"
(cd "$repo/sdk/platform/native/yore-native" &&
  MACOSX_DEPLOYMENT_TARGET=14.0 CARGO_TARGET_DIR="$out/cargo" \
    RUSTFLAGS="--remap-path-prefix=$repo=. --remap-path-prefix=$HOME/.cargo=cargo --remap-path-prefix=$HOME/.rustup=rustup" \
    cargo build --release --locked -j "$jobs" --no-default-features \
    --features input,macos,skia,rtc,webgl >/dev/null)

step "template"
rtc_build="$rtc/build"
archives=("$out/libyore-skia.a" "$out/cargo/release/libyore_native.a" "$skia_out"/*.a
  "$out/libyore-yoga.a" "$out/sdl/lib/libSDL3.a"
  "$rtc_build/libdatachannel/libdatachannel.a" "$rtc_build/libdatachannel/deps/libjuice/libjuice.a"
  "$rtc_build/libdatachannel/deps/usrsctp/usrsctplib/libusrsctp.a"
  "$rtc_build/prefix/lib/libmbedtls.a" "$rtc_build/prefix/lib/libmbedx509.a"
  "$rtc_build/prefix/lib/libmbedcrypto.a" "$angle/angle-all.o")
for input in "${archives[@]}"; do [[ -f "$input" ]] || { echo "missing link input $input" >&2; exit 1; }; done
# Every default-visibility entry point bun:ffi may reach. A hidden definition is internal to its
# library (bindings.cc's helpers the Rust half calls) and cannot be exported.
{ nm -gUm "${archives[@]}" 2>/dev/null || true; } | awk '$3=="private" {print $5}' | sort -u >"$out/hidden.txt"
{
  llvm-nm -gU --defined-only "${archives[@]}" 2>/dev/null | awk 'NF==3 && ($2=="T") {print $3}' |
    grep -E '^_(ys_|yore_|yp_|yw_|YG|SDL_|rtc[A-Z]|yrtc_)' | sort -u | comm -23 - "$out/hidden.txt"
  cat "$angle/angle-exports.txt"
} | sort -u >"$out/exports.txt"
cat >"$out/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>computer.yore</string>
<key>CFBundleName</key><string>Yore</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSCameraUsageDescription</key><string>Yore uses your camera when you open a camera app.</string>
<key>NSMicrophoneUsageDescription</key><string>Yore uses your microphone when you record audio.</string>
</dict></plist>
PLIST
plutil -lint "$out/Info.plist" >/dev/null
# The frameworks the archives call: Skia and the Rust half's (build-skia-ffi.mjs), SDL's
# (its sdl3.pc), and ANGLE's (link-angle.sh).
{
  for f in Metal MetalKit QuartzCore Cocoa CoreFoundation CoreGraphics CoreText ImageIO PDFKit \
    AVFoundation CoreVideo Vision UniformTypeIdentifiers IOKit IOSurface Foundation; do
    echo "-framework $f"
  done
  { grep -oE -- '-Wl,-(weak_)?framework,[A-Za-z]+' "$out/sdl/lib/pkgconfig/sdl3.pc" || true; } | sort -u
  { grep -oE -- '-liconv' "$out/sdl/lib/pkgconfig/sdl3.pc" || true; } | sort -u
  echo "-lobjc"
  echo "-Wl,-ObjC"
  # A bare executable has no bundle, so its Info.plist is a section of the executable:
  # what macOS reads for the camera and microphone prompts, and the signature's identifier.
  echo "-Wl,-sectcreate,__TEXT,__info_plist,$out/Info.plist"
} | sort -u >"$out/link.rsp"
# SKIP_LINK=1 stops here (the archives and lists only), e.g. while the Bun build is still running.
[[ "${SKIP_LINK:-}" == 1 ]] && { step "archives ready; link skipped"; exit 0; }
inputs="$(IFS=,; echo "${archives[*]}")"
(cd "$bun_src" && bun scripts/build.ts --profile=release --buildDir="$bun_build" --remap-paths=on \
  --keep-unwind=on --link-inputs="$inputs" --link-flags-file="$out/link.rsp" \
  --exports-file="$out/exports.txt" -j"$jobs" >&2)
cp "$bun_build/bun" "$out/template"
step "wrote $out/template ($(wc -l <"$out/exports.txt" | tr -d ' ') exports)"
