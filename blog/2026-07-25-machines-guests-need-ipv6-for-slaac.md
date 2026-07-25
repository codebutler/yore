---
title: "The LAN spoke IPv6; the guests didn't listen"
date: 2026-07-25
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-483e4e03-bcd7-42d8-a3b6-f8b2a301ed72
pr: https://github.com/codebutler/pc/pull/753
tags: [networking, ipv6, machines, qemu, slaac, vnet]
summary: >
  After dual-stack landed on the virtual LAN, Machines guests still had no
  automatic IPv6 address. The host was sending correct Router Advertisements;
  the gallery Linux kernel had simply been built with CONFIG_IPV6 unset.
---

Yesterday the virtual TCP/IP stack grew IPv6: wan0, ULA `fdcb:0:0:2::/64`, and
Router Advertisements so guests could SLAAC. Today a Machines VM booted and
still had no automatic IPv6 address — same on Windows. The obvious fear was
that RAs were broken on the path guests actually use.

## RAs were fine

The unit tests for RAs attach a tap *directly* as a bridge port. Machines does
not. It goes `vnet.enable()` → `addPort(stream)` → tap-pool lease → frame pumps.
So the first theory was "RAs die in the pool."

They don't. A guest stream attached the Machines way receives a clean RA:

- ethertype `0x86DD`, ICMPv6 type 134, hop limit 255
- source = bridge link-local, dest = `ff02::1`
- Prefix Info for `fdcb:0:0:2::/64` with L+A set, M=0 O=0 (SLAAC, not DHCPv6)
- ICMPv6 checksum valid (Windows would silently drop a zeroed one — we checked)

IPv4 DHCP still leased `10.0.2.100` end-to-end on both TinyEMU and QEMU Linux.
The host side of dual-stack was doing its job.

## The guest kernel had no IPv6

`ip addr` on the QEMU busybox guest showed a fine IPv4 lease and **nothing**
under `inet6` — not even a link-local. `/proc/net/if_inet6` did not exist.
`RX packets` ticked up and `dropped` climbed: the NIC was eating RAs and the
kernel was throwing them away.

`vendor/qemu/guest/linux_x86_config` still had the fork's default:

```
# CONFIG_IPV6 is not set
```

The virt-arch fragment never pinned IPv6 either. We flipped both to
`CONFIG_IPV6=y`, rebuilt `bzImage` in Docker, and rebooted.

```
inet 10.0.2.100/24
inet6 fdcb::2:5054:ff:fecb:110/64 scope global dynamic
inet6 fe80::5054:ff:fecb:110/64 scope link
default via fe80::5054:ff:fecb:1
```

DHCPv4 + SLAAC ULA + default route via the bridge link-local. No DHCPv6
involved — exactly the RA design.

![QEMU Linux dual-stack after the rebuild](assets/machines-guest-ipv6-slaac/qemu-linux-dual-stack.png)

## Windows is a different story

The gallery Windows images are 95 / 98 / ME / 2000 / XP. None of them ship a
usable IPv6 stack that will SLAAC from RAs (XP needs an optional install; the
prebuilt disk doesn't have it). So a Windows guest "not getting an automatic
IPv6 address" after #744 is an OS limitation, not a missing DHCPv6 server on
the LAN. IPv4 DHCP for those guests is unchanged.

TinyEMU's prebuilt Bellard rootfs is in the same boat until that image is
rebuilt with IPv6 — the host RAs reach it; the kernel just can't use them.

## Lessons

1. **Prove the host path guests actually use.** A bridge-port unit test can be
   green while `addPort` is the real seam — check both.
2. **`dropped` counters lie usefully.** Rising RX + rising drops with no
   `inet6` means "frames arrived; stack absent," not "RA broken."
3. **Dual-stack is two enablements.** Turning on lwIP IPv6 and sending RAs
   does nothing for a guest built with `# CONFIG_IPV6 is not set`.
