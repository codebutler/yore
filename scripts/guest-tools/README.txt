PC GUEST TOOLS
==============

Integration tools for Linux guests running in the Machines app (issue #435).
The pc desktop's gateway (default 10.0.2.1) offers two services on the
virtual LAN (see the TCP/IP control panel's Host services section):

  :564   the 9P export of pc's filesystem   (mount -t 9p, trans=tcp)
  :1024  the /Ctl desktop-control bridge    (open / notify / clipget / clipset)

Install (as root):

  # Mount this CD on a SUBDIRECTORY of /mnt (NOT /mnt itself — pc-mount uses
  # /mnt/pc, and mounting the CD over /mnt would hide it and make /mnt/pc
  # unwritable):
  mkdir -p /mnt/cd && mount /dev/sr0 /mnt/cd
  cd /mnt/cd && sh install.sh

This copies to /usr/local/bin:

  pc-mount [mountpoint]     mount pc's filesystem (default /mnt/pc)
  pcctl open <app|path>     launch a pc app / open a file on the desktop
  pcctl notify <text>       post a desktop notification
  pcctl clipget             print pc's clipboard
  pcctl clipset [text]      set pc's clipboard (or from stdin)

and, when qemu-ga is installed in the guest, sets it up on /dev/ttyS1
(COM2) so the host's Power Off button performs a CLEAN shutdown instead of
a hard stop.

pc-mount tries the "host9p" virtio-9p device first (present when the VM was
booted with pc's filesystem device enabled — no network setup at all), then
falls back to 9P over TCP. On the TCP path, pc-mount and pcctl bring the
virtual NIC up with DHCP automatically if the guest has no default route yet
(the gateway runs a DHCP server), so you don't have to run udhcpc by hand —
"Network is unreachable" should fix itself on first use.

Requirements: a Linux guest with busybox/coreutils, `nc` for pcctl, kernel
9p support for pc-mount (CONFIG_NET_9P_VIRTIO for the virtio path,
CONFIG_NET_9P + trans=tcp for the TCP path), and — TCP path only — a
DHCP-capable virtual NIC (`udhcpc`; the gateway is auto-detected from the
default route, override with PC_GATEWAY=<ip>).
