#!/bin/bash
# Packs the tree build.sh has made into pacman packages, unsigned:
#   make-package.sh <folder they go to>
# yore-desktop, and yore-repository when the repository's public key is there
# (packaging/arch/repository/yore.asc).
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
[ $# = 1 ] || { sed -n '3p' "$0" >&2; exit 64; }
out="$(mkdir -p "$1" && cd "$1" && pwd)"
[ "$(git -C "$here" rev-parse --is-shallow-repository)" = false ] ||
  { echo "The version counts the commits, and this checkout has not all of them" >&2; exit 1; }
commit="$(git -C "$here" describe --always --dirty --exclude '*')"
version="0.1.0.r$(git -C "$here" rev-list --count HEAD).g$(git -C "$here" rev-parse --short HEAD)"
docker run --rm -v "${YORE_LINUX_VOLUME:-yore-linux-build}":/b:ro -v "$here/packaging/arch":/arch:ro -v "$out":/out \
  -e YORE_LINUX_VERSION="$version" -e COMMIT="$commit" -e OWNER="$(id -u):$(id -g)" yore-linux-build:latest bash -euo pipefail -c '
  built="$(cat /b/stage.commit 2>/dev/null || true)"
  [ "$built" = "$COMMIT" ] ||
    { echo "The tree that is built is of ${built:-an unknown commit}, not of $COMMIT: run build.sh" >&2; exit 1; }
  # makepkg is run by no root, and writes beside its PKGBUILD.
  useradd -m builder
  cp -r /arch /home/builder/arch
  mkdir /home/builder/out
  chown -R builder: /home/builder
  export PKGEXT=.pkg.tar.zst PKGDEST=/home/builder/out YORE_LINUX_STAGE=/b/stage
  cd /home/builder/arch
  # What it is built with is not asked for: it is built.
  su builder -c "umask 022; makepkg --nodeps"
  cd repository
  if [ -f yore.asc ]; then su builder -c "umask 022; makepkg --nodeps"
  else echo "There is no yore.asc: no yore-repository"; fi
  cp /home/builder/out/*.pkg.tar.zst /out/
  chown "$OWNER" /out/*.pkg.tar.zst'
ls -l "$out"
