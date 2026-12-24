#!/bin/bash
# The Linux desktop, built, packaged and run with no screen, in a container:
#   check-desktop.sh [<folder for the pictures and logs>]
# scripts/e2e/linux-web.ts holds web pages to their rules, linux-share.ts there
# the file server to what it may take of the computer, and
# scripts/e2e/linux-desktop.ts says what else is held.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
out="$(mkdir -p "${1:-$here/linux-desktop-check}" && cd "${1:-$here/linux-desktop-check}" && pwd)"
chmod 777 "$out"
"$here/scripts/native/linux/build.sh"
# WebKit's sandbox makes user namespaces, which Docker does not let a program do.
# (An app that a page holds up never ends: the time limit says so.)
docker run --rm --init --shm-size=1g --security-opt seccomp=unconfined --security-opt systempaths=unconfined \
  -v yore-linux-build:/b:ro -v "$here":/src:ro -w /src yore-linux-build:latest bash -euo pipefail -c '
  mkdir -p /web/web
  cp /b/native/lib/libyore-web.so /web/
  cp /b/native/lib/web/libyore-web-process.so /web/web/
  cc -std=gnu17 -O2 -Wall -Wextra -Werror -fPIC -fvisibility=hidden -shared -o /web/web/liar.so \
    scripts/e2e/linux-web-liar.c $(pkg-config --cflags --libs wpe-web-process-extension-2.0)
  useradd -m yore
  install -d -m 700 -o yore /run/yore
  su yore -c "XDG_RUNTIME_DIR=/run/yore timeout 600 /b/bun/bun scripts/e2e/linux-web.ts /web /b/native/lib/libyore-skia.so"
  # Without what WebKit plays with, a page that has a player ends.
  rm /usr/lib/gstreamer-1.0/libgstautodetect.so
  su yore -c "XDG_RUNTIME_DIR=/run/yore timeout 60 /b/bun/bun scripts/e2e/linux-web.ts /web /b/native/lib/libyore-skia.so no-media"' |
  tee "$out/web.log"
# In a container that is thrown away, the tree goes where a package puts it.
docker run --rm -v yore-linux-build:/b:ro -v "$here":/src:ro -v "$out":/out -w /src \
  yore-linux-build:latest bash -euo pipefail -c '
  cp -a /b/stage/. /
  useradd -m yore
  su yore -c "cd /src && timeout 300 /b/bun/bun scripts/e2e/linux-share.ts" | tee /out/share.log
  su yore -c "cd /src && /b/bun/bun scripts/e2e/linux-desktop.ts --out /out"'
