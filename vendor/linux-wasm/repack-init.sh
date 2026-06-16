#!/bin/sh
# repack-init.sh — fold the edited ./pc-init into initramfs.cpio.gz as /init.
#
# The kernel boots from initramfs.cpio.gz; its /init is this directory's pc-init
# (build.sh installs pc-init over upstream's patches/initramfs/init, then appends
# it LAST to the cpio). Editing pc-init alone has no effect until it's repacked.
# This appends the current pc-init as a fresh ./init entry: the kernel's cpio
# extractor applies entries in order, so the last /init wins — exactly how the
# full build adds it. Lets us update just /init without a full kernel rebuild.
set -e
cd "$(dirname "$0")"

[ -f pc-init ] || { echo "no pc-init here"; exit 1; }
[ -f initramfs.cpio.gz ] || { echo "no initramfs.cpio.gz here"; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp pc-init "$work/init"

gzip -dc initramfs.cpio.gz > "$work/initramfs.cpio"
# Append ./init last (overrides the existing /init on extraction).
( cd "$work" && echo "./init" | cpio -o --format=newc -A -O initramfs.cpio 2>/dev/null )
gzip -9 -c "$work/initramfs.cpio" > initramfs.cpio.gz

echo "repacked initramfs.cpio.gz; /init is now pc-init ($(wc -c < pc-init) bytes)"
