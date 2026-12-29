#!/bin/bash
# Writes the guest container image to a bootable disk for run-vm.sh: an ext4
# root (made with mke2fs -d, so nothing is mounted), its kernel and initramfs.
#   build-image.sh [guest image] [size]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
image="${1:-yore-linux-guest:latest}"
size="${2:-12G}"
vm="${YORE_LINUX_VM:-$HOME/Library/Caches/Yore Native/linux/vm}"
mkdir -p "$vm"
rm -rf "$vm/new"
mkdir "$vm/new"
[ "$image" = yore-linux-guest:latest ] && docker build -t "$image" -f "$here/guest/Containerfile" "$here/guest"
# The guest's own SSH key, for vm-ssh.sh.
[ -f "$vm/ssh-key" ] || ssh-keygen -q -t ed25519 -N "" -C yore-vm -f "$vm/ssh-key"
# The disk leaves the container as a sparse archive: a shared folder cannot
# hold the holes, and 12 GB of zeros would be written out.
docker run --rm -e SIZE="$size" -e KEY="$(cat "$vm/ssh-key.pub")" --entrypoint /bin/bash "$image" -euo pipefail -c '
  work=/var/tmp/yore; root=$work/root; mkdir -p $root
  tar -C / --one-file-system --numeric-owner --xattrs --acls -cf - \
    --exclude=./var/tmp/yore --exclude=./proc --exclude=./sys --exclude=./dev --exclude=./.dockerenv . |
    tar -C $root --xattrs --acls -xpf -
  mkdir -p $root/proc $root/sys $root/dev
  echo yore > $root/etc/hostname
  printf "127.0.0.1 localhost yore\n::1 localhost\n" > $root/etc/hosts
  rm -f $root/etc/resolv.conf; : > $root/etc/machine-id
  echo "/dev/vda / ext4 rw,relatime 0 1" > $root/etc/fstab
  install -d -m 700 -o yore -g yore $root/home/yore/.ssh
  echo "$KEY" > $root/home/yore/.ssh/authorized_keys
  chown yore:yore $root/home/yore/.ssh/authorized_keys; chmod 600 $root/home/yore/.ssh/authorized_keys
  truncate -s "$SIZE" $work/root.img
  mke2fs -q -t ext4 -L yore -d $root $work/root.img >&2
  cp /boot/Image /boot/yore-initramfs.img $work/
  tar -C $work -Scf - root.img Image yore-initramfs.img' | tar -C "$vm/new" -xf -
[ "$(stat -f %z "$vm/new/root.img" 2>/dev/null || stat -c %s "$vm/new/root.img")" -gt 1000000000 ] ||
  { echo "The guest disk was not written whole" >&2; exit 1; }
mv -f "$vm"/new/* "$vm/"
rmdir "$vm/new"
ls -las "$vm"
