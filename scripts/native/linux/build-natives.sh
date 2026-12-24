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
#   build-natives.sh eis    libyore-eis.so: what a program does with the desktop
#                           over libei (eis/eis.c)
#   build-natives.sh media  yore-media: sound files, films and the pictures of
#                           other programs, decoded by the system's FFmpeg
#                           (ffmpeg/)
#   build-natives.sh web    libyore-web.so: web pages, by the system's WPE
#                           WebKit (webkit/web.c), and the module its processes
#                           load (webkit/process.c), in web/
#   build-natives.sh engines  the engines' programs, into engines/: a game
#                           console (engine/libretro.c), Doom (engine/doom),
#                           WASM-4 on Wasmtime (engine/wasm4.c), Ruffle
#                           (engine/flash) and projectM (engine/milkdrop.c)
#   build-natives.sh angle  angle/: WebGL (build-angle.sh)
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
    --no-default-features --features input,skia,webgl -j "$jobs"
  clang++ -std=c++20 -O2 -DNDEBUG -fPIC -shared -fvisibility=hidden \
    -DSK_GANESH -DSK_GL -DSK_UNICODE_ICU_IMPLEMENTATION -I"$skia" \
    "$here/sdk/platform/native/skia/bindings.cc" "$here/sdk/platform/native/skia/svg.cc" \
    "$here/sdk/platform/native/linux/wayland/client-drag.cc" \
    "$here/sdk/platform/native/linux/wayland/client-frames.cc" \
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
    "-DCMAKE_PROJECT_libdatachannel_INCLUDE=$here/sdk/platform/native/yore-native/src/rtc_shown.cmake"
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

eis() {
  # shellcheck disable=SC2046 # pkg-config's words are arguments
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -fPIC -fvisibility=hidden -shared \
    -Wl,--no-undefined -Wl,-soname,libyore-eis.so -o "$native/lib/libyore-eis.so.tmp" \
    "$here/sdk/platform/native/linux/eis/eis.c" $(pkg-config --cflags --libs libeis-1.0) -lpthread
  mv "$native/lib/libyore-eis.so.tmp" "$native/lib/libyore-eis.so"
}

media() {
  # shellcheck disable=SC2046 # pkg-config's words are arguments
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -fPIE -pie -fstack-protector-strong \
    -Wl,-z,relro,-z,now -Wl,--no-undefined -o "$native/lib/yore-media.tmp" \
    "$here"/sdk/platform/native/linux/ffmpeg/{apart,media,film,picture,input}.c \
    $(pkg-config --cflags --libs libavformat libavcodec libavutil libswresample libswscale) -lpthread -lm
  mv "$native/lib/yore-media.tmp" "$native/lib/yore-media"
}

web() {
  local source="$here/sdk/platform/native/linux/webkit"
  local flags=(-std=gnu17 -O2 -Wall -Wextra -Werror -fPIC -fvisibility=hidden -shared -Wl,--no-undefined)
  mkdir -p "$native/lib/web"
  # shellcheck disable=SC2046 # pkg-config's words are arguments
  cc "${flags[@]}" -Wl,-soname,libyore-web.so -o "$native/lib/libyore-web.so.tmp" "$source/web.c" \
    $(pkg-config --cflags --libs wpe-webkit-2.0 wpe-platform-2.0)
  mv "$native/lib/libyore-web.so.tmp" "$native/lib/libyore-web.so"
  # shellcheck disable=SC2046 # pkg-config's words are arguments
  cc "${flags[@]}" -Wl,-soname,libyore-web-process.so -o "$native/lib/web/libyore-web-process.so.tmp" \
    "$source/process.c" $(pkg-config --cflags --libs wpe-web-process-extension-2.0)
  mv "$native/lib/web/libyore-web-process.so.tmp" "$native/lib/web/libyore-web-process.so"
}

engines() {
  local source="$here/sdk/platform/native/linux/engine" out="$native/lib/engines"
  local flags=(-std=gnu17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -fPIE -pie -Wl,-z,relro,-z,now)
  mkdir -p "$out"
  cc "${flags[@]}" -I"$here/vendor/libretro" -o "$out/libretro.tmp" \
    "$source/engine.c" "$source/libretro.c" -lm
  mv "$out/libretro.tmp" "$out/libretro"
  doom "$source" "$out"
  wasm4 "$source" "$out"
  milkdrop "$source" "$out"
  flash "$source" "$out"
}

# fetched <url> <sha256> <file>: a file of somebody's, as it was when it was pinned.
fetched() {
  mkdir -p "$(dirname "$3")"
  [ -f "$3" ] || curl -fsSL "$1" -o "$3"
  echo "$2  $3" | sha256sum -c --quiet -
}

# Doom, from the source its WebAssembly is built from (vendor/doom/SOURCE.md),
# as it is. What it asks of the system is engine/doom's, in place of its own.
doom() {
  local revision=65e0d3ae2ffa604155eebd96ed40da6567bd08f4 port="$1/doom"
  local archive="$cache/dl/doom-wasm-$revision.tar.gz" game="$native/src/doom-wasm-$revision"
  local objects="$native/doom-build" left_out unit
  mkdir -p "$cache/dl" "$native/src"
  fetched "https://codeload.github.com/cloudflare/doom-wasm/tar.gz/$revision" \
    9be6e02bb1f4f4b00f73d21b0c1ba4f2b8087e3c6cb1f477435baa390b3aa482 "$archive"
  rm -rf "$game" "$objects"
  mkdir -p "$objects"
  tar -xzf "$archive" -C "$native/src"
  left_out='src/(i_main|i_video|i_videohr|i_joystick|i_endoom|i_cdmus|i_pcsound|i_midipipe|i_musicpack|i_sdlmusic|icon|d_dedicated|z_native|w_file_win32)\.c|textscreen/txt_(sdl|fileselect)\.c'
  # Its characters are signed and its sums wrap, as in the build whose saved
  # games, demos and matches these are. One file takes <string.h> for granted.
  local flags=(-std=gnu17 -O2 -fPIE -D_GNU_SOURCE -fsigned-char -fwrapv -fno-strict-aliasing
    -I"$port" -I"$game/src" -I"$game/src/doom" -I"$game/opl" -I"$game/textscreen")
  for unit in "$game"/src/*.c "$game"/src/doom/*.c "$game"/textscreen/*.c "$game"/opl/opl{,_sdl,_queue,3}.c; do
    [[ "$unit" =~ $left_out ]] || echo "$unit"
  done | (cd "$objects" && xargs -P "$jobs" -n 8 cc "${flags[@]}" -include string.h -w -c)
  # Where its temporary files are is said in engine/doom/doom.c.
  objcopy --weaken-symbol=M_TempFile "$objects/m_misc.o"
  cc "${flags[@]}" -Wall -Wextra -Werror -isystem "$game/src" -pie -Wl,-z,relro,-z,now -o "$2/doom.tmp" \
    "$1/engine.c" "$port"/{doom,screen,sound}.c "$objects"/*.o -lm
  mv "$2/doom.tmp" "$2/doom"
}

# WASM-4: the console's own drawing and sound, and Wasmtime as its makers build
# it, in one program.
wasm4() {
  local version=52.0.1 machine arch digest file
  machine="$(uname -m)"
  case "$machine" in
    aarch64) digest=5d4362d027f65428c39c2b79fd1f59c757770efdff33dacd6e419c56efad6bc3 ;;
    x86_64) digest=a700878350b2bd6ac51396504acb7c5ef89817dd8e72f9e8a7be5888396c65e2 ;;
    *) echo "no Wasmtime for $machine" >&2; return 1 ;;
  esac
  arch="wasmtime-v$version-$machine-linux-c-api"
  fetched "https://github.com/bytecodealliance/wasmtime/releases/download/v$version/$arch.tar.xz" \
    "$digest" "$cache/dl/$arch.tar.xz"
  [ -d "$native/src/$arch" ] || {
    rm -rf "$native/src/$arch.tmp"
    mkdir -p "$native/src/$arch.tmp"
    tar -xJf "$cache/dl/$arch.tar.xz" -C "$native/src/$arch.tmp" "$arch/include" "$arch/lib/libwasmtime.a"
    mv "$native/src/$arch.tmp/$arch" "$native/src/$arch"
    rmdir "$native/src/$arch.tmp"
  }
  local console="$cache/dl/wasm4-a79314df03c7"
  while read -r digest file; do
    fetched "https://raw.githubusercontent.com/aduros/wasm4/a79314df03c7c859239f81a3958152c09c3aeaf9/runtimes/native/src/$file" \
      "$digest" "$console/$file"
  done <<FILES
779bbecbed05df9ea0a0ccaae85da1263731778acc35cba868f68d7f7e7b9646 apu.c
d474dc7b91d9b2c65d2205e77fa61e33a3c1d7ca2be4b927ab749a48cfb44b50 apu.h
2f05f98dbafba09bdfbc88b108d232c7eab69f8ed5c0ca48bd4e810fc22d3a6f framebuffer.c
48d541203b38a79ca63031c40f9f485637ac556ff3341b6e07df1af9aadc3fe7 framebuffer.h
7b84e97bab5232ec2588b822905cc8168a11f7812d5c67c642281bbbd840eefb util.c
6b3d1e47e1071eafcadce8bf322c875d9412249f0de712b3ac3f52a66d315566 util.h
FILES
  # Numbers of a cartridge's go round where they are too large.
  local flags=(-std=gnu17 -O2 -fwrapv -fPIE -D_GNU_SOURCE) objects="$native/wasm4-build"
  rm -rf "$objects"
  mkdir -p "$objects"
  (cd "$objects" && cc "${flags[@]}" -w -c "$console"/{framebuffer,util}.c)
  cc "${flags[@]}" -Wall -Wextra -Werror -isystem "$console" -isystem "$native/src/$arch/include" \
    -pie -Wl,-z,relro,-z,now -Wl,--gc-sections -o "$2/wasm4.tmp" "$1/engine.c" "$1/wasm4.c" "$objects"/*.o \
    "$native/src/$arch/lib/libwasmtime.a" -lm
  mv "$2/wasm4.tmp" "$2/wasm4"
}

# MilkDrop: projectM, at the commit its WebAssembly is built from
# (vendor/projectm/SOURCE.md), as it is, for OpenGL ES 3 as there.
milkdrop() {
  local revision=4967dc003e5206d7df3ff447287f7609c47d2343 eval=e8c311e86f4d8c082e96e02b6a33525034eee6d4
  local source="$native/src/projectm-$revision" build="$native/projectm-build" libraries
  fetched "https://codeload.github.com/projectM-visualizer/projectm/tar.gz/$revision" \
    c9df02438e379191773bd1f019ce2391a1d645d00bfb559c183a801fb3f46e63 "$cache/dl/projectm-$revision.tar.gz"
  fetched "https://codeload.github.com/projectM-visualizer/projectm-eval/tar.gz/$eval" \
    9e22b6d5bbbf2af9383d3f19bb6ef4956289cfa1608fefcadf149eb3180e4918 "$cache/dl/projectm-eval-$eval.tar.gz"
  mkdir -p "$native/src"
  rm -rf "$source"
  tar -xzf "$cache/dl/projectm-$revision.tar.gz" -C "$native/src" --exclude '*.milk'
  mkdir -p "$source/vendor/projectm-eval"
  tar -xzf "$cache/dl/projectm-eval-$eval.tar.gz" -C "$source/vendor/projectm-eval" --strip-components 1
  cmake -S "$source" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DENABLE_GLES=ON \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DENABLE_SYSTEM_PROJECTM_EVAL=OFF -DENABLE_SYSTEM_GLM=OFF \
    -DENABLE_PLAYLIST=OFF -DENABLE_SDL_UI=OFF -DBUILD_TESTING=OFF -DBUILD_DOCS=OFF -DENABLE_DEBUG_POSTFIX=OFF -DENABLE_INSTALL=OFF
  cmake --build "$build" --parallel "$jobs"
  mapfile -t libraries < <(find "$build" -name '*.a' | sort)
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -DPROJECTM_STATIC_DEFINE -fPIE -pie -Wl,-z,relro,-z,now \
    -isystem "$source/src/api/include" \
    -isystem "$(dirname "$(dirname "$(find "$build" -name projectM_export.h -path '*projectM-4*' | head -1)")")" \
    -o "$2/milkdrop.tmp" "$1/engine.c" "$1/milkdrop.c" -Wl,--start-group "${libraries[@]}" -Wl,--end-group \
    -lEGL -lGLESv2 -lz -lstdc++ -lm
  mv "$2/milkdrop.tmp" "$2/milkdrop"
}

# Flash: Ruffle, from its source as it is, in a program of our own beside it.
flash() {
  local revision=68637ea65d2b27e2e1c15c4bbf3ddaae5b5df547 archive source="$native/flash-build"
  archive="$cache/dl/ruffle-$revision.tar.gz"
  fetched "https://codeload.github.com/ruffle-rs/ruffle/tar.gz/$revision" \
    0eb1e76c8dc34f4ae1557a0526e66e32479d25c4e249c590c981b334b6f2e3be "$archive"
  if [ "$(cat "$source/revision" 2>/dev/null)" != "$revision" ]; then
    rm -rf "$source"
    mkdir -p "$source/ruffle"
    # Its tests are most of it.
    tar -xzf "$archive" -C "$source/ruffle" --strip-components 1 --exclude '*/tests/*' --exclude '*/web/packages/*'
    echo "$revision" >"$source/revision"
  fi
  rm -rf "$source/flash"
  cp -R "$1/flash" "$source/flash"
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -fPIE -c -o "$source/engine.o" "$1/engine.c"
  ENGINE_OBJECT="$source/engine.o" CARGO_HOME="$cache/cargo" CARGO_TARGET_DIR="$native/cargo-target-flash" \
    cargo build --release --locked --manifest-path "$source/flash/Cargo.toml" --jobs "$jobs"
  cp "$native/cargo-target-flash/release/flash" "$2/flash.tmp"
  mv "$2/flash.tmp" "$2/flash"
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

angle() {
  "$here/scripts/native/linux/build-angle.sh"
}

for step in "$@"; do
  case "$step" in sdl | yoga | ffi | rtc | cast | eis | media | web | engines | angle | llama) "$step" ;; *) echo "unknown step: $step" >&2; exit 2 ;; esac
done
ls -la "$native/lib"
