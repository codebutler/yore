#!/bin/sh
# install.sh — PC Guest Tools installer (run as root from the mounted CD).
# Copies pcctl + pc-mount to /usr/local/bin, prepares /mnt/pc, and — when
# qemu-ga is installed and the guest uses busybox init — installs the ttyS1
# guest-agent service so the host's Power Off does a clean shutdown (pc#436).

set -e
SRC=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BIN=/usr/local/bin

echo "PC Guest Tools installer"
echo "  source: $SRC"

mkdir -p "$BIN"
for tool in pcctl pc-mount; do
  cp "$SRC/bin/$tool" "$BIN/$tool"
  chmod 0755 "$BIN/$tool"
  echo "  installed $BIN/$tool"
done

mkdir -p /mnt/pc

if command -v qemu-ga >/dev/null 2>&1; then
  if [ -d /etc/init.d ]; then
    cp "$SRC/etc/S98qemu-ga" /etc/init.d/S98qemu-ga
    chmod 0755 /etc/init.d/S98qemu-ga
    /etc/init.d/S98qemu-ga start || true
    echo "  installed /etc/init.d/S98qemu-ga (clean Power Off from the host)"
  else
    echo "  note: qemu-ga found but no /etc/init.d — start it yourself:"
    echo "        qemu-ga -m isa-serial -p /dev/ttyS1 -d"
  fi
else
  echo "  note: qemu-ga not installed — the host Power Off will hard-stop."
  echo "        Install your distro's qemu-guest-agent package to enable"
  echo "        clean shutdown."
fi

echo
echo "Done. Try:"
echo "  pc-mount            # pc's files at /mnt/pc"
echo "  pcctl notify hello  # a desktop notification"
