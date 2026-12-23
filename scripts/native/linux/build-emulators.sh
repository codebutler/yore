#!/bin/bash
# Builds packages of the emulators that no distribution has as Yore needs them,
# unsigned, for this computer's kind of processor:
#   build-emulators.sh <folder they go to> <executor|…>…
# Each is packaging/arch/<name>, built in the build container. Its source and
# what is compiled stay in the volume yore-emulator-build for the next time;
# remove it with `docker volume rm`. Nothing publishes them yet: publish.ts
# knows only yore-desktop and yore-repository.
#   EMULATOR_SOURCE=<checkout>  build that one from there, at its own commit
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
[ $# -ge 2 ] || { sed -n '4p' "$0" >&2; exit 64; }
out="$(mkdir -p "$1" && cd "$1" && pwd)"
shift
image="${YORE_LINUX_IMAGE:-yore-linux-build:latest}"
container="${YORE_LINUX_CONTAINER:-yore-linux-emulators-$$}"
trap 'docker rm -f "$container" >/dev/null 2>&1; exit 130' INT TERM HUP
docker run --rm --name "$container" ${YORE_LINUX_CPUS:+--cpus "$YORE_LINUX_CPUS"} \
  -v "${YORE_EMULATOR_VOLUME:-yore-emulator-build}":/b -v "$here/packaging/arch":/arch:ro \
  -v "$out":/out ${EMULATOR_SOURCE:+-v "$EMULATOR_SOURCE":/source:ro} \
  -e JOBS="${JOBS:-}" -e OWNER="$(id -u):$(id -g)" -e PACKAGES="$*" "$image" bash -euo pipefail -c '
  # makepkg is run by no root.
  useradd -m builder
  mkdir -p /b/out && chown builder: /b /b/out
  export PKGEXT=.pkg.tar.zst PKGDEST=/b/out BUILDDIR=/b/build JOBS="${JOBS:-$(nproc)}"
  install -d -o builder "$BUILDDIR"
  if [ -d /source ]; then
    su builder -c "git config --global --add safe.directory \"*\""
    git config --global --add safe.directory "*"
  fi
  for each in $PACKAGES; do
    cp -r "/arch/$each" "/home/builder/$each"
    if [ -d /source ]; then
      export EMULATOR_SOURCE=/source
      sed -i "s/^_commit=.*/_commit=$(git -C /source rev-parse HEAD)/" "/home/builder/$each/PKGBUILD"
    fi
    chown -R builder: "/home/builder/$each"
    cd "/home/builder/$each"
    pacman -Syu --noconfirm --needed $(bash -c ". ./PKGBUILD
      printf \"%s\n\" \"\${depends[@]}\" \"\${makedepends[@]}\"") >/dev/null
    rm -f "$PKGDEST"/yore-"$each"-[0-9]*
    su builder -c "umask 022; makepkg --nodeps --force"
    install -m 644 -o "${OWNER%:*}" -g "${OWNER#*:}" "$PKGDEST"/yore-"$each"-[0-9]*.pkg.tar.zst /out/
  done' &
wait $!
ls -l "$out"
