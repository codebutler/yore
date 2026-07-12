PC GUEST TOOLS
==============

Integration tools for Linux guests running in the Machines app (issue #435).
The pc desktop's gateway (default 10.0.2.1) offers two services on the
virtual LAN (see the TCP/IP control panel's Host services section):

  :564   the 9P export of pc's filesystem   (mount -t 9p, trans=tcp)
  :1024  the /Ctl desktop-control bridge    (open / notify / clipget / clipset)

Install (from this mounted CD, as root):

  sh install.sh

This copies to /usr/local/bin:

  pc-mount [mountpoint]     mount pc's filesystem (default /mnt/pc)
  pcctl open <app|path>     launch a pc app / open a file on the desktop
  pcctl notify <text>       post a desktop notification
  pcctl clipget             print pc's clipboard
  pcctl clipset [text]      set pc's clipboard (or from stdin)

and, when qemu-ga is installed in the guest, sets it up on /dev/ttyS1
(COM2) so the host's Power Off button performs a CLEAN shutdown instead of
a hard stop.

Requirements: a Linux guest with busybox/coreutils, `nc` for pcctl,
kernel 9p support (CONFIG_NET_9P + trans=tcp) for pc-mount, and DHCP on
the virtual NIC (the gateway is auto-detected from the default route;
override with PC_GATEWAY=<ip>).
