#!/bin/bash
# Builds the whole Linux desktop in its container (Containerfile), from a clean
# checkout too:
#   build.sh
# The tree a package holds is then at /b/stage in the volume yore-linux-build,
# where vm-ssh.sh --sync and dev-loop.sh take it from. The native libraries are
# kept there between builds; the first one builds Skia, and the Bun that
# compiles Yore ahead of time and runs it (vendor/bun/build-linux.sh). JIT=1
# packs bundles for stock Bun instead.
#
# YORE_LINUX_VOLUME, YORE_LINUX_CONTAINER, YORE_LINUX_IMAGE and YORE_LINUX_BASE name
# another volume, container, image and base image: a build that nothing kept from
# others goes into.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
image="${YORE_LINUX_IMAGE:-yore-linux-build:latest}"
volume="${YORE_LINUX_VOLUME:-yore-linux-build}"
"$here/scripts/native/linux/base-image.sh"
docker build -t "$image" --build-arg BASE="${YORE_LINUX_BASE:-yore-archlinuxarm:base}" -f "$here/scripts/native/linux/Containerfile" "$here/scripts/native/linux"
# Whose tree it is (make-package.sh).
commit="$(git -C "$here" describe --always --dirty --exclude '*')"
# Ctrl+C reaches docker, and not what runs in the container.
container="${YORE_LINUX_CONTAINER:-yore-linux-build-$$}"
trap 'docker rm -f "$container" >/dev/null 2>&1; exit 130' INT TERM HUP
docker run --rm --name "$container" -v "$volume":/b -v "$here":/src:ro -w /src -e COMMIT="$commit" -e JOBS="${JOBS:-4}" -e JIT="${JIT:-0}" "$image" bash -euo pipefail -c '
  export YORE_LINUX_BUN=/b/bun/bun
  [ -x "$YORE_LINUX_BUN" ] || { mkdir -p /b/bun; pacman -Sy --noconfirm bun >/dev/null; install -m 755 /usr/bin/bun "$YORE_LINUX_BUN"; }
  # Only what a changed vendor/skia/native-linux.gn asks for is compiled again.
  scripts/native/linux/build-skia.sh
  scripts/native/linux/build-natives.sh sdl yoga ffi rtc cast eis media web engines angle llama
  options=(--jobs "$JOBS")
  if [ "$JIT" = 1 ]; then options+=(--jit); else YORE_LINUX_BUN="$(vendor/bun/build-linux.sh)"; fi
  # A tree of its own first: an app that is no longer made leaves nothing behind.
  rm -rf /b/stage.new
  "$YORE_LINUX_BUN" scripts/native/package-linux-desktop.mjs --out /b/stage.new "${options[@]}"
  rm -rf /b/stage /b/stage.commit
  mv /b/stage.new /b/stage
  echo "$COMMIT" > /b/stage.commit' &
wait $!
