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
#   build-natives.sh llama  llama/: llama.cpp's server, which runs the language
#                           models Butler talks to, and one library per kind of
#                           processor, chosen as it starts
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

# No SSL, no web page and no way to start programs: it reads a model file and
# answers on one socket (sdk/platform/native/linux/language-models/). Nothing
# outside the processors' libraries is compiled for more than the oldest
# processor (armv8.0, x86-64), so the package runs on every one.
llama() {
  local revision=7b923e60af99239b876f33c192b736623ab573cf # v1.2.0
  local archive="$cache/dl/llama.cpp-$revision.tar.gz" source="$native/src/llama.cpp-$revision"
  local build="$native/llama-build" out="$native/lib/llama"
  mkdir -p "$cache/dl" "$native/src"
  [ -f "$archive" ] || curl -fsSL "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/$revision" -o "$archive"
  echo "f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0  $archive" | sha256sum -c -
  [ -d "$source" ] || { tar -xzf "$archive" -C "$native/src"; }
  # Neither the source's folder nor a git around it goes into the program.
  local paths="-ffile-prefix-map=$source=llama.cpp -ffile-prefix-map=$build=llama.cpp/build"
  cmake -S "$source" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    "-DCMAKE_C_FLAGS=$paths" "-DCMAKE_CXX_FLAGS=$paths" -DCMAKE_DISABLE_FIND_PACKAGE_Git=ON \
    -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON '-DCMAKE_INSTALL_RPATH=$ORIGIN' \
    -DBUILD_SHARED_LIBS=ON -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_NATIVE=OFF \
    -DGGML_OPENMP=OFF -DLLAMA_OPENSSL=OFF -DLLAMA_SUBPROCESS=OFF -DLLAMA_BUILD_UI=OFF \
    -DLLAMA_USE_PREBUILT_UI=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_BUILD_TESTS=OFF \
    -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=ON
  ninja -C "$build" -j "$jobs" llama-server
  rm -rf "$out.new"
  mkdir -p "$out.new"
  install -m 755 "$build/bin/llama-server" "$build"/bin/libggml-cpu-*.so "$out.new/"
  # What the server links to, each under the name it asks for.
  (cd "$build/bin" && LD_LIBRARY_PATH=. ldd llama-server | awk '$3 ~ /^\.\// { print $1 }') |
    while read -r name; do install -m 755 "$build/bin/$name" "$out.new/$name"; done
  install -m 644 "$source/LICENSE" "$out.new/LICENSE"
  rm -rf "$out"
  mv "$out.new" "$out"
  ls -la "$out"
}

for step in "$@"; do
  case "$step" in sdl | yoga | ffi | rtc | cast | media | llama) "$step" ;; *) echo "unknown step: $step" >&2; exit 2 ;; esac
done
ls -la "$native/lib"
