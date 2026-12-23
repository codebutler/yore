#!/bin/bash
# Builds the Linux native libraries inside the build container
# (Containerfile), from sources already in $YORE_LINUX_CACHE:
#   build-natives.sh sdl    SDL3 (Wayland only) into $cache/native/sdl
#   build-natives.sh yoga   libyore-yoga.so, the pinned Yoga and its bridge
#   build-natives.sh ffi    libyore-skia.so: yore-native, bindings.cc and the
#                           Skia archives of build-skia.sh
#   build-natives.sh rtc    libyore-rtc.so: libdatachannel with Mbed TLS, at the
#                           commits vendor/libdatachannel/manifest.json pins,
#                           and yore-native's shim (as build-rtc.mjs builds
#                           it, with yrtc_shown_certificate)
#   build-natives.sh cast   libyore-cast.so: the PipeWire stream a shared
#                           screen or window is (pipewire/cast.c)
#   build-natives.sh media  libyore-media.so: sound files, decoded by the
#                           system's FFmpeg (ffmpeg/media.c)
#   build-natives.sh engines  the engines' programs, into engines/: a game
#                           console (engine/libretro.c) and Doom (engine/doom)
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
cache="${YORE_LINUX_CACHE:-/b}"
native="$cache/native"
jobs="${JOBS:-4}"
mkdir -p "$native/lib"

sdl() {
  local version=3.4.16
  mkdir -p "$cache/dl"
  [ -f "$cache/dl/SDL3-$version.tar.gz" ] || curl -fsSL "https://github.com/libsdl-org/SDL/releases/download/release-$version/SDL3-$version.tar.gz" -o "$cache/dl/SDL3-$version.tar.gz"
  echo "7322236cd12090c3eb40b9728be4d49c76f66ad17d04369584d4ecad5cf77c68  $cache/dl/SDL3-$version.tar.gz" | sha256sum -c -
  mkdir -p "$native/src"
  tar -xf "$cache/dl/SDL3-$version.tar.gz" -C "$native/src"
  cmake -S "$native/src/SDL3-$version" -B "$native/sdl-build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$native/sdl" -DCMAKE_INSTALL_LIBDIR=lib \
    -DSDL_SHARED=ON -DSDL_STATIC=OFF -DSDL_TEST_LIBRARY=OFF -DSDL_TESTS=OFF -DSDL_EXAMPLES=OFF \
    -DSDL_HIDAPI_LIBUSB=OFF -DSDL_X11=OFF -DSDL_WAYLAND=ON -DSDL_WAYLAND_LIBDECOR=OFF
  cmake --build "$native/sdl-build" --parallel "$jobs"
  cmake --install "$native/sdl-build"
  cp -a "$native"/sdl/lib/libSDL3.so* "$native/lib/"
}

yoga() {
  local revision=f42d532527974a4504e644f6836946ad108d4133
  local archive="$cache/dl/yoga-$revision.tar.gz" source="$native/src/yoga-$revision"
  mkdir -p "$cache/dl"
  [ -f "$archive" ] || curl -fsSL "https://codeload.github.com/react/yoga/tar.gz/$revision" -o "$archive"
  echo "e517cb487891b49bfc2b4801eb13e737c8ecff14a3e56a9a8f39b4ac30ce3297  $archive" | sha256sum -c -
  mkdir -p "$native/src"
  rm -rf "$source"
  tar -xzf "$archive" -C "$native/src"
  (cd "$source" && patch --batch --forward -p1 < "$here/vendor/yoga/current-grid.patch")
  python3 "$source/enums.py" >/dev/null
  find "$source/yoga" -name '*.cpp' | sort > "$native/yoga-units"
  echo "$here/scripts/native/scriptc/yoga/bridge.cpp" >> "$native/yoga-units"
  # The flags of build-dylib.mjs, so both hosts lay out the same.
  xargs clang++ -std=c++20 -O2 -fPIC -fexceptions -DNDEBUG -include cfloat -I"$source" \
    -shared -Wl,-soname,libyore-yoga.so -o "$native/lib/libyore-yoga.so" < "$native/yoga-units"
}

ffi() {
  local skia="$cache/skia-cache/skia" out="$cache/skia-cache/skia/out/NativeLinux"
  export CARGO_HOME="$cache/cargo" CARGO_TARGET_DIR="$native/cargo-target"
  cargo build --release --locked --manifest-path "$here/sdk/platform/native/yore-native/Cargo.toml" \
    --no-default-features --features input,skia -j "$jobs"
  clang++ -std=c++20 -O2 -DNDEBUG -fPIC -shared -fvisibility=hidden \
    -DSK_GANESH -DSK_GL -DSK_UNICODE_ICU_IMPLEMENTATION -I"$skia" \
    "$here/sdk/platform/native/skia/bindings.cc" "$here/sdk/platform/native/skia/svg.cc" \
    "$here/sdk/platform/native/linux/wayland/client-drag.cc" \
    -Wl,--whole-archive "$CARGO_TARGET_DIR/release/libyore_native.a" -Wl,--no-whole-archive \
    -Wl,--start-group "$out"/*.a -Wl,--end-group \
    -L"$native/lib" -lSDL3 -lwayland-client -linput -ludev -lseat -lgbm -lxkbcommon -lEGL -lGLESv2 -lfontconfig -lpthread -ldl -lm \
    -Wl,--no-undefined -Wl,-soname,libyore-skia.so '-Wl,-rpath,$ORIGIN' \
    -o "$native/lib/libyore-skia.so.tmp"
  mv "$native/lib/libyore-skia.so.tmp" "$native/lib/libyore-skia.so"
}

# Clones source <name> of the WebRTC manifest at its pinned commit.
rtc_source() {
  local manifest="$here/vendor/libdatachannel/manifest.json" directory="$native/src/$1" url tag commit
  read -r url tag commit < <(python3 -c '
import json, sys
pin = json.load(open(sys.argv[1]))["sources"][sys.argv[2]]
print(pin["url"], pin["tag"], pin["commit"])' "$manifest" "$1")
  if [ ! -d "$directory" ]; then
    git -c advice.detachedHead=false clone --quiet --branch "$tag" --depth 1 "$url" "$directory"
    git -C "$directory" submodule update --quiet --init --depth 1
  fi
  # The submodules are part of the commit, so a clean tree at it is all of it.
  [ "$(git -C "$directory" rev-parse HEAD)" = "$commit" ] || { echo "$directory is not at $commit" >&2; exit 1; }
  [ -z "$(git -C "$directory" status --porcelain)" ] || { echo "$directory has changes" >&2; exit 1; }
}

rtc() {
  local build="$native/rtc-build"
  local prefix="$build/prefix" data="$build/libdatachannel" config="$build/yore-mbedtls-config.h"
  mkdir -p "$native/src" "$build"
  rtc_source mbedtls
  rtc_source libdatachannel
  echo '#define MBEDTLS_SSL_DTLS_SRTP' > "$config"
  local flags="-DMBEDTLS_USER_CONFIG_FILE='\"$config\"'"
  local common=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_POSITION_INDEPENDENT_CODE=ON
    "-DCMAKE_C_FLAGS=$flags" "-DCMAKE_CXX_FLAGS=$flags" "-DCMAKE_PREFIX_PATH=$prefix"
    "-DCMAKE_INSTALL_PREFIX=$prefix" -DCMAKE_INSTALL_LIBDIR=lib -Wno-deprecated)
  cmake -S "$native/src/mbedtls" -B "$build/mbedtls" "${common[@]}" -DENABLE_TESTING=OFF -DENABLE_PROGRAMS=OFF
  ninja -C "$build/mbedtls" -j "$jobs" install > /dev/null
  cmake -S "$native/src/libdatachannel" -B "$data" "${common[@]}" -DUSE_MBEDTLS=ON -DNO_MEDIA=ON \
    -DNO_WEBSOCKET=ON -DNO_EXAMPLES=ON -DNO_TESTS=ON -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_PROJECT_libdatachannel_INCLUDE="$here/sdk/platform/native/yore-native/src/rtc_shown.cmake"
  ninja -C "$data" -j "$jobs"
  export CARGO_HOME="$cache/cargo" CARGO_TARGET_DIR="$native/cargo-target-rtc"
  cargo build --release --locked --manifest-path "$here/sdk/platform/native/yore-native/Cargo.toml" \
    --no-default-features --features rtc -j "$jobs"
  clang++ -O2 -shared -Wl,--whole-archive "$CARGO_TARGET_DIR/release/libyore_native.a" \
    "$data/libdatachannel.a" -Wl,--no-whole-archive -Wl,--start-group \
    "$data/deps/libjuice/libjuice.a" "$data/deps/usrsctp/usrsctplib/libusrsctp.a" \
    "$prefix/lib/libmbedtls.a" "$prefix/lib/libmbedx509.a" "$prefix/lib/libmbedcrypto.a" -Wl,--end-group \
    -lpthread -ldl -lm -Wl,--no-undefined -Wl,-soname,libyore-rtc.so -o "$native/lib/libyore-rtc.so.tmp"
  mv "$native/lib/libyore-rtc.so.tmp" "$native/lib/libyore-rtc.so"
}

cast() {
  # shellcheck disable=SC2046 # pkg-config's words are arguments
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -Wno-missing-field-initializers -fPIC -fvisibility=hidden -shared \
    -Wl,--no-undefined -Wl,-soname,libyore-cast.so -o "$native/lib/libyore-cast.so.tmp" \
    "$here/sdk/platform/native/linux/pipewire/cast.c" $(pkg-config --cflags --libs libpipewire-0.3)
  mv "$native/lib/libyore-cast.so.tmp" "$native/lib/libyore-cast.so"
}

media() {
  # shellcheck disable=SC2046 # pkg-config's words are arguments
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -fPIC -fvisibility=hidden -shared \
    -Wl,--no-undefined -Wl,-soname,libyore-media.so -o "$native/lib/libyore-media.so.tmp" \
    "$here/sdk/platform/native/linux/ffmpeg/media.c" \
    $(pkg-config --cflags --libs libavformat libavcodec libavutil libswresample)
  mv "$native/lib/libyore-media.so.tmp" "$native/lib/libyore-media.so"
}

engines() {
  local source="$here/sdk/platform/native/linux/engine" out="$native/lib/engines"
  local flags=(-std=gnu17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -fPIE -pie -Wl,-z,relro,-z,now)
  mkdir -p "$out"
  cc "${flags[@]}" -I"$here/vendor/libretro" -o "$out/libretro.tmp" \
    "$source/engine.c" "$source/libretro.c" -lm
  mv "$out/libretro.tmp" "$out/libretro"
  doom "$source" "$out"
}

# Doom, from the source its WebAssembly is built from (vendor/doom/SOURCE.md),
# as it is. What it asks of the system is engine/doom's, in place of its own.
doom() {
  local revision=65e0d3ae2ffa604155eebd96ed40da6567bd08f4 port="$1/doom"
  local archive="$cache/dl/doom-wasm-$revision.tar.gz" game="$native/src/doom-wasm-$revision"
  local objects="$native/doom-build" left_out unit
  mkdir -p "$cache/dl" "$native/src"
  [ -f "$archive" ] || curl -fsSL "https://codeload.github.com/cloudflare/doom-wasm/tar.gz/$revision" -o "$archive"
  echo "9be6e02bb1f4f4b00f73d21b0c1ba4f2b8087e3c6cb1f477435baa390b3aa482  $archive" | sha256sum -c -
  rm -rf "$game" "$objects"
  mkdir -p "$objects"
  tar -xzf "$archive" -C "$native/src"
  left_out='src/(i_main|i_video|i_videohr|i_joystick|i_endoom|i_cdmus|i_pcsound|i_midipipe|i_musicpack|i_sdlmusic|icon|d_dedicated|z_native|w_file_win32)\.c|textscreen/txt_(sdl|fileselect)\.c'
  # Its characters are signed and its sums wrap, as in the build whose saved
  # games, demos and matches these are.
  local flags=(-std=gnu17 -O2 -fPIE -D_GNU_SOURCE -fsigned-char -fwrapv -fno-strict-aliasing
    -I"$port" -I"$game/src" -I"$game/src/doom" -I"$game/opl" -I"$game/textscreen")
  for unit in "$game"/src/*.c "$game"/src/doom/*.c "$game"/textscreen/*.c "$game"/opl/opl{,_sdl,_queue,3}.c; do
    [[ "$unit" =~ $left_out ]] || echo "$unit"
  done | (cd "$objects" && xargs -P "$jobs" -n 8 cc "${flags[@]}" -w -c)
  cc "${flags[@]}" -Wall -Wextra -Werror -isystem "$game/src" -pie -Wl,-z,relro,-z,now -o "$2/doom.tmp" \
    "$1/engine.c" "$port"/{doom,screen,sound}.c "$objects"/*.o -lm
  mv "$2/doom.tmp" "$2/doom"
}

for step in "$@"; do
  case "$step" in sdl | yoga | ffi | rtc | cast | media | engines) "$step" ;; *) echo "unknown step: $step" >&2; exit 2 ;; esac
done
ls -la "$native/lib"
