#!/bin/bash
# Stages the shared runtime every Yore app on Linux runs on into the tree
# <root> (build-apps.ts fills the rest), inside the build container:
#   stage-natives.sh <root>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
native="${YORE_LINUX_CACHE:-/b}/native/lib"
bun="${YORE_LINUX_BUN:-${YORE_LINUX_CACHE:-/b}/bun/bun}"
root="${1:?usage: stage-natives.sh <root>}"
lib="$root/usr/lib/yore"
mkdir -p "$lib"
install -m 755 "$bun" "$lib/bun"
install -m 755 "$native/libyore-skia.so" "$native/libyore-yoga.so" "$native/libyore-rtc.so" "$native/libyore-cast.so" "$native/libyore-eis.so" "$native/libyore-web.so" "$lib/"
install -m 755 -s "$native/yore-media" "$lib/yore-media"
install -m 755 "$native/libSDL3.so.0" "$lib/libSDL3.so.0"
mkdir -p "$lib/llama"
install -m 755 "$native"/llama/llama-server "$native"/llama/*.so* "$lib/llama/"
# In a folder of its own: WebKit loads every module it finds in one.
install -Dm 755 "$native/web/libyore-web-process.so" "$lib/web/libyore-web-process.so"
# Loaded by an app that asks for WebGL, and by no other.
install -Dm 755 -t "$lib/angle" "$native"/angle/*.so
install -Dm 644 -t "$root/usr/share/licenses/yore-desktop/angle" "$native"/angle/licenses/*
strip --strip-unneeded "$lib"/*.so* "$lib"/web/*.so "$lib"/llama/*
install -Dm 755 -t "$lib/engines" "$native"/engines/*
strip "$lib"/engines/*
install -Dm 644 "$here/../../../vendor/doom/doom1.wad" "$lib/engines/doom1.wad"
"$bun" "$here/stage-presets.ts" "$lib/engines/presets"
cc -std=c17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -o "$lib/yore-launch" "$here/yore-launch.c"
cc -std=c17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -o "$lib/yore-keep" "$here/yore-keep.c"
cc -std=c17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -o "$lib/yore-apart" "$here/yore-apart.c"
cc -std=c17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -o "$lib/yore-pam-helper" "$here/yore-pam-helper.c" -lpam
cc -std=c17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -fPIC -fvisibility=hidden -shared -Wl,-soname,libyore-fuse.so \
  -o "$lib/libyore-fuse.so" "$here/../../../sdk/platform/native/linux/fuse/reader.c"
cc -std=c17 -O2 -Wall -Wextra -Werror -D_GNU_SOURCE -fPIC -fvisibility=hidden -shared -Wl,-soname,libyore-usb.so \
  -o "$lib/libyore-usb.so" "$here/../../../sdk/platform/native/linux/usb/bulk.c"
install -Dm 644 "$here/session/yore.pam" "$root/etc/pam.d/yore"
install -Dm 644 "$here/session/yore-login.pam" "$root/etc/pam.d/yore-login"
install -Dm 644 "$here/session/yore-check.pam" "$root/etc/pam.d/yore-check"
ls -la "$lib"
