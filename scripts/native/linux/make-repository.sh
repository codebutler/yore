#!/bin/bash
# Makes a signed pacman repository of the packages in a folder:
#   make-repository.sh --packages <folder> --out <folder> [--previous <folder>]
#
# <out> then holds the packages, a signature of each, and the database `yore`
# with its own, as they are served from packages/arch/<architecture>/.
# --previous is a folder with the database that is served now (yore.db and
# yore.db.sig): its packages stay in the new one. A file it names is never
# made again, as whoever has fetched it keeps it for good.
#
# It signs with the secret key $YORE_PACMAN_SIGNING_KEY (armored; its
# passphrase, if any, in $YORE_PACMAN_SIGNING_PASSPHRASE), in a keyring of its
# own that is gone when it ends. It uploads nothing.
set -euo pipefail
packages="" out="" previous=""
while [ $# -gt 0 ]; do
  case $1 in
    --packages) packages=$2 ;;
    --out) out=$2 ;;
    --previous) previous=$2 ;;
    *) echo "make-repository.sh: what is $1?" >&2; exit 64 ;;
  esac
  shift 2
done
[ -d "$packages" ] && [ -n "$out" ] || { sed -n '2,3p' "$0" >&2; exit 64; }
[ -n "${YORE_PACMAN_SIGNING_KEY:-}" ] || { echo "There is no signing key (YORE_PACMAN_SIGNING_KEY)" >&2; exit 78; }
mkdir -p "$out"
[ -z "$(ls -A "$out")" ] || { echo "$out is not empty" >&2; exit 73; }

export GNUPGHOME
GNUPGHOME="$(mktemp -d)"
trap 'gpgconf --kill all; rm -rf "$GNUPGHOME"' EXIT
# repo-add runs gpg by itself: how it gets the passphrase is said here.
umask 077
printf 'batch\nno-tty\n' > "$GNUPGHOME/gpg.conf"
if [ -n "${YORE_PACMAN_SIGNING_PASSPHRASE:-}" ]; then
  printf '%s' "$YORE_PACMAN_SIGNING_PASSPHRASE" > "$GNUPGHOME/passphrase"
  printf 'pinentry-mode loopback\npassphrase-file %s\n' "$GNUPGHOME/passphrase" >> "$GNUPGHOME/gpg.conf"
fi
printf '%s\n' "$YORE_PACMAN_SIGNING_KEY" | gpg --quiet --import
umask 022
key="$(gpg --list-secret-keys --with-colons | awk -F: '/^fpr/ { print $10; exit }')"

if [ -n "$previous" ]; then
  # Under the names repo-add works on; the copies below are what is served.
  for part in db files; do
    [ -f "$previous/yore.$part" ] || { echo "$previous has no yore.$part" >&2; exit 66; }
    gpg --quiet --verify "$previous/yore.$part.sig" "$previous/yore.$part"
    cp "$previous/yore.$part" "$out/yore.$part.tar.gz"
    cp "$previous/yore.$part.sig" "$out/yore.$part.tar.gz.sig"
  done
  served="$(bsdtar -xOf "$out/yore.db.tar.gz" '*/desc' | grep -A1 '^%FILENAME%$' || true)"
else served=""; fi

added=()
for file in "$packages"/*.pkg.tar.*; do
  [ -f "$file" ] && [ "${file%.sig}" = "$file" ] || continue
  name="$(basename "$file")"
  if grep -qxF "$name" <<< "$served"; then
    echo "$name is served already, and stays as it is"
    continue
  fi
  cp "$file" "$out/"
  gpg --quiet --local-user "$key" --detach-sign "$out/$name"
  added+=("$name")
done
[ ${#added[@]} -gt 0 ] || { echo "No package is new" >&2; exit 65; }
cd "$out"
repo-add --quiet --sign --key "$key" yore.db.tar.gz "${added[@]}"
for part in db files; do
  for signature in "" .sig; do
    rm -f "yore.$part$signature" "yore.$part.tar.gz.old$signature"
    mv "yore.$part.tar.gz$signature" "yore.$part$signature"
  done
done
ls -l
