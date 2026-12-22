#!/bin/bash
# The Linux desktop, built, packaged and run with no screen, in the build
# container (Containerfile):
#   check-desktop.sh [<folder for the pictures and logs>]
# What is built is kept in the volume yore-linux-build; the package is made
# anew. scripts/e2e/linux-desktop.ts says what is held.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
out="$(mkdir -p "${1:-$here/linux-desktop-check}" && cd "${1:-$here/linux-desktop-check}" && pwd)"
chmod 777 "$out"
image=yore-linux-build:latest
docker build -t "$image" -f "$here/scripts/native/linux/Containerfile" "$here/scripts/native/linux"
docker run --rm -v yore-linux-build:/b -v "$here":/src:ro -v "$out":/out -w /src \
  -e JOBS="${JOBS:-4}" "$image" bash -euo pipefail -c '
  command -v bun >/dev/null || pacman -Sy --noconfirm bun >/dev/null
  export YORE_LINUX_BUN=/usr/bin/bun
  [ -f /b/skia-cache/skia/out/NativeLinux/libskia.a ] || scripts/native/linux/build-skia.sh
  scripts/native/linux/build-natives.sh sdl yoga ffi rtc cast media
  # In the container that is thrown away, the package goes where it belongs.
  bun scripts/native/package-linux-desktop.mjs --out /tmp/package --jobs "$JOBS"
  cp -a /tmp/package/. /
  useradd -m yore
  su yore -c "cd /src && bun scripts/e2e/linux-desktop.ts --out /out"'
