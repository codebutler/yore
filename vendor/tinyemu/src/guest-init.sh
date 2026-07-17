#!/bin/sh
# pc's /sbin/init for the TinyEMU RISC-V guest — Bellard's original buildroot
# init (mount -a; a shell on /dev/hvc0) plus network bring-up and an auto-mount
# of pc's shared VFS. fetch-guest.sh writes this over /sbin/init in the fetched
# rootfs; see vendor/tinyemu/SOURCE.md.

export PATH=/bin:/sbin:/usr/bin:/usr/sbin:/usr/local/bin
export HOME=/root
export TERM=vt100

mount -a

ifconfig lo 127.0.0.1

# The virtio NIC is bridged onto pc's js/vnet LAN (gateway 10.0.2.1/24). Use a
# static address outside the DHCP pool (.100–.200) — the gateway is on-subnet,
# so no default route is needed. (Single-instance: two networked TinyEMU VMs
# at once would collide on this address; DHCP would be the upgrade.)
ifconfig eth0 10.0.2.15 netmask 255.255.255.0 up 2>/dev/null

# Mount pc's shared VFS at /mnt/pc over 9P (trans=tcp to the gateway's :564
# export — the same 9P server the QEMU guests reach). Backgrounded with a few
# retries: the host attaches the vnet bridge port just after the guest boots,
# so the first attempt can lose the race — and the shell must not block on it.
# Best-effort: a disabled LAN or a kernel without the 9p/tcp transport just
# leaves /mnt/pc empty.
mkdir -p /mnt/pc
(
  i=0
  while [ $i -lt 10 ]; do
    mount -t 9p -o trans=tcp,port=564,version=9p2000.L,msize=131072 10.0.2.1 /mnt/pc 2>/dev/null && break
    sleep 1
    i=$((i + 1))
  done
) &

cd $HOME

while /bin/true; do

  setsid sh -c 'exec sh < /dev/hvc0 > /dev/hvc0 2>&1'

done
