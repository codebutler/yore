#!/bin/bash
# The base of the build container and of the QEMU guest,
# yore-archlinuxarm:base: Arch Linux ARM's root filesystem, taken only when
# its signature is that of the Arch Linux ARM build system.
#   base-image.sh [<folder the download is kept in>]
set -euo pipefail
image="${YORE_LINUX_BASE:-yore-archlinuxarm:base}"
# A debian:stable-slim, by what is in it.
debian=debian@sha256:09afc6087a444deec19abd798c3329eb75ced50e45e37455e4fe638ef4bc84db
signer=68B3537F39A313B3E574D06777193F152BDBE6A6
name=ArchLinuxARM-aarch64-latest.tar.gz
folder="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/yore-linux/rootfs}"
if docker image inspect "$image" >/dev/null 2>&1; then
  echo "$image is there"
  exit 0
fi
mkdir -p "$folder"
for file in "$name" "$name.sig"; do
  [ -f "$folder/$file" ] || {
    curl -fL --retry 3 -o "$folder/$file.part" "http://os.archlinuxarm.org/os/$file"
    mv "$folder/$file.part" "$folder/$file"
  }
done
# The signer's key comes from a key server; only its fingerprint is trusted.
# GnuPG runs in a Debian container, which the host may not have.
docker run --rm -v "$folder":/rootfs:ro -e SIGNER="$signer" -e NAME="$name" "$debian" bash -euo pipefail -c '
  apt-get update -qq && apt-get install -qq -y gnupg ca-certificates >/dev/null 2>&1
  gpg --batch --quiet --keyserver hkps://keyserver.ubuntu.com --recv-keys "$SIGNER"
  gpg --batch --status-fd 1 --verify "/rootfs/$NAME.sig" "/rootfs/$NAME" 2>/dev/null |
    grep -q "^\[GNUPG:\] VALIDSIG .*$SIGNER\$"' ||
  { echo "$folder/$name is not signed by Arch Linux ARM" >&2; exit 1; }
gzip -dc "$folder/$name" | docker import - "$image"
