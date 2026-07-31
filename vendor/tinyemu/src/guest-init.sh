#!/bin/sh
# Yore's /sbin/init for the TinyEMU RISC-V guest — Bellard's original buildroot
# init (mount -a; a shell on /dev/hvc0) plus network bring-up and an auto-mount
# of YoreFS. fetch-guest.sh writes this over /sbin/init in the fetched
# rootfs; see vendor/tinyemu/SOURCE.md.

export PATH=/bin:/sbin:/usr/bin:/usr/sbin:/usr/local/bin
export HOME=/root
export TERM=vt100

mount -a

ifconfig lo 127.0.0.1

# The virtio NIC is bridged onto Yore's js/vnet LAN (gateway 10.0.2.1/24).
# DHCP (#658): lease from the gateway's pool so each instance gets a unique
# address — two networked TinyEMU VMs no longer collide on a static IP.
# -b: keep retrying in the background (the host attaches the vnet bridge port
# just after the guest boots, so the first DISCOVER can lose the race) and
# stay resident for renewals. The `ifconfig up` probe doubles as the
# NIC-presence test (this fstab mounts no sysfs). Best-effort: no NIC / no
# LAN just leaves the guest offline.
if ifconfig eth0 up 2>/dev/null; then
  udhcpc -i eth0 -b -s /etc/udhcpc.script >/dev/null 2>&1 &
fi

# Yore's files at /mnt/yore — native virtio-9p first (#658): the "yorevfs" mount tag
# is the raw-passthrough device wired straight to YoreFS via 9P, no
# network in the path (works with the LAN off). msize 32768 stays within the
# device's 16-entry virtio ring (no indirect descriptors). Fallback: 9p over
# TCP to the vnet gateway's :564 export (an older committed engine, or the
# profile shipped without the fs device), backgrounded with retries since the
# vnet port attaches after boot. Best-effort either way: no transport just
# leaves /mnt/yore empty.
mkdir -p /mnt/yore
if ! mount -t 9p -o trans=virtio,version=9p2000.L,msize=32768 yorevfs /mnt/yore 2>/dev/null; then
  (
    i=0
    while [ $i -lt 10 ]; do
      mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=131072 10.0.2.1 /mnt/yore 2>/dev/null && break
      sleep 1
      i=$((i + 1))
    done
  ) &
fi

cd $HOME

while /bin/true; do

  setsid sh -c 'exec sh < /dev/hvc0 > /dev/hvc0 2>&1'

done
