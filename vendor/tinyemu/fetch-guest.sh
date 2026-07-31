#!/bin/bash
# Fetch + verify the vendored RISC-V guest image for the Machines `tinyemu`
# backend: Fabrice Bellard's prebuilt buildroot RISC-V Linux, the exact assets
# his JSLinux RISC-V demo boots.
#
#   vendor/tinyemu/fetch-guest.sh [out-dir]
#
# These three files are committed under vendor/tinyemu/ (like qemu's busybox
# guest) and loaded lazily by URL on first boot:
#   bbl64.bin          — Berkeley Boot Loader (BBL) + OpenSBI, the M-mode bios
#   kernel-riscv64.bin  — Linux 4.15 riscv64 (Image), console=hvc0
#   root-riscv64.bin    — 4 MB ext2 buildroot rootfs (busybox userland)
#
# Provenance + license notes are in SOURCE.md. Re-run this to refresh them.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST="${1:-$SCRIPT_DIR}"

# Pinned upstream disk image (bellard.org/tinyemu).
URL="https://bellard.org/tinyemu/diskimage-linux-riscv-2018-09-23.tar.gz"
SHA256="808ecc1b32efdd76103172129b77b46002a616dff2270664207c291e4fde9e14"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "=== fetch guest image ==="
curl -sSL -o "$WORK/img.tar.gz" "$URL"
echo "$SHA256  $WORK/img.tar.gz" | sha256sum -c -
mkdir -p "$WORK/img"
tar xzf "$WORK/img.tar.gz" -C "$WORK/img" --strip-components=1

cp "$WORK/img/bbl64.bin" "$DIST/bbl64.bin"
cp "$WORK/img/kernel-riscv64.bin" "$DIST/kernel-riscv64.bin"
cp "$WORK/img/root-riscv64.bin" "$DIST/root-riscv64.bin"

# Patch /sbin/init in the ext2 rootfs to bring up the NIC (DHCP) and
# auto-mount pc's VFS at /mnt/yore over 9P — virtio-9p native, TCP fallback
# (src/guest-init.sh replaces Bellard's original init; src/guest-udhcpc.script
# is the udhcpc event hook — see SOURCE.md). debugfs edits the image in place;
# no loopback mount needed.
echo "=== patch guest /sbin/init + /etc/udhcpc.script (DHCP + 9P mount) ==="
command -v debugfs >/dev/null 2>&1 || { echo "debugfs (e2fsprogs) required to patch the rootfs"; exit 1; }
write_guest_file() { # <local-src> <guest-path>
  debugfs -w -R "rm $2" "$DIST/root-riscv64.bin" >/dev/null 2>&1 || true
  debugfs -w -R "write $1 $2" "$DIST/root-riscv64.bin" >/dev/null
  # Restore root ownership + the executable bit debugfs's `write` doesn't set.
  debugfs -w -R "sif $2 mode 0100755" "$DIST/root-riscv64.bin" >/dev/null
  debugfs -w -R "sif $2 uid 0" "$DIST/root-riscv64.bin" >/dev/null
  debugfs -w -R "sif $2 gid 0" "$DIST/root-riscv64.bin" >/dev/null
}
write_guest_file "$SCRIPT_DIR/src/guest-init.sh" /sbin/init
write_guest_file "$SCRIPT_DIR/src/guest-udhcpc.script" /etc/udhcpc.script
# pcctl — desktop control (/Ctl) over the TCP NIC; this kernel has no vsock, so
# it uses the transport-neutral protocol over plain TCP (issue #727).
write_guest_file "$SCRIPT_DIR/src/guest-pcctl.sh" /usr/bin/pcctl

echo "=== vendored guest ==="
( cd "$DIST" && sha256sum bbl64.bin kernel-riscv64.bin root-riscv64.bin )
echo "done — guest refreshed (commit it per vendor rules)"
