#!/bin/bash
# Builds the packages that run Windows programs on an ARM computer, unsigned:
#   build-wine.sh <folder they go to> [wine-fex|wine]
# yore-wine-fex and yore-wine (packaging/arch/wine-fex and wine), in the build
# container. An hour or more and about 8 GB in the volume yore-wine-build,
# which keeps the sources and what is compiled for the next time; remove it
# with `docker volume rm`. Nothing publishes them yet: publish.ts knows only
# yore-desktop and yore-repository.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
[ $# = 1 ] || [ $# = 2 ] || { sed -n '3p' "$0" >&2; exit 64; }
out="$(mkdir -p "$1" && cd "$1" && pwd)"
image="${YORE_LINUX_IMAGE:-yore-linux-build:latest}"
container="${YORE_LINUX_CONTAINER:-yore-linux-wine-$$}"
trap 'docker rm -f "$container" >/dev/null 2>&1; exit 130' INT TERM HUP
docker run --rm --name "$container" ${YORE_LINUX_CPUS:+--cpus "$YORE_LINUX_CPUS"} \
  -v "${YORE_WINE_VOLUME:-yore-wine-build}":/b -v "$here/packaging/arch":/arch:ro -v "$out":/out \
  -e JOBS="${JOBS:-}" -e OWNER="$(id -u):$(id -g)" -e PACKAGES="${2:-wine-fex wine}" "$image" bash -euo pipefail -c '
  [ "$(uname -m)" = aarch64 ] || { echo "These are for ARM; elsewhere there is wine itself" >&2; exit 1; }
  # makepkg is run by no root.
  useradd -m builder
  mkdir -p /b/out && chown builder: /b /b/out
  export PKGEXT=.pkg.tar.zst PKGDEST=/b/out SRCDEST=/b/sources BUILDDIR=/b/build JOBS="${JOBS:-$(nproc)}"
  install -d -o builder "$SRCDEST" "$BUILDDIR"
  for each in $PACKAGES; do
    cp -r "/arch/$each" "/home/builder/$each"
    chown -R builder: "/home/builder/$each"
    cd "/home/builder/$each"
    # Not the other of the two: it is only used once both are installed.
    pacman -Syu --noconfirm --needed $(bash -c ". ./PKGBUILD
      printf \"%s\n\" \"\${depends[@]}\" \"\${makedepends[@]}\" cups" | grep -v "^yore-") >/dev/null
    rm -f "$PKGDEST"/yore-"$each"-[0-9]*
    su builder -c "umask 022; makepkg --nodeps --force"
    install -m 644 -o "${OWNER%:*}" -g "${OWNER#*:}" "$PKGDEST"/yore-"$each"-[0-9]*.pkg.tar.zst /out/
  done' &
wait $!
ls -l "$out"
