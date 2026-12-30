---
title: "The LAN spoke IPv6; the guests didn't listen"
date: 2026-07-25T15:35:21Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-483e4e03-bcd7-42d8-a3b6-f8b2a301ed72
pr: https://github.com/codebutler/yore/pull/753
tags: [networking, ipv6, machines, qemu, v86, slaac, vnet, ne2k]
summary: >
  After dual-stack landed on the virtual LAN, Machines guests still had no
  automatic IPv6 address. QEMU gallery Linux lacked CONFIG_IPV6; v86's ne2k
  stub dropped all ethernet multicast, so RAs never reached XP/Linux guests.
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

## Windows XP can SLAAC — once IPv6 is installed

XP does support RA/SLAAC; that *is* how its IPv6 stack gets addresses (no
DHCPv6 address assignment). IPv6 just isn't installed by default. In `cmd`:

```
netsh interface ipv6 install
```

(or the older `ipv6 install`). After that it solicits and should SLAAC onto
`fdcb:0:0:2::/64`. The gallery disk ships without that optional component, so a
fresh boot looks IPv4-only until you install it. 95 / 98 / ME / 2000 are a
different story — no usable inbox IPv6.

## …except v86's ne2k was eating the RAs

Eric then reported the real XP (and Linux-on-v86) failure mode: after
`ipv6 enable`, link-local appeared, but **no ULA**. Same shape on a v86 Linux
guest with IPv6 on — `fe80::` yes, SLAAC no.

That is not "XP can't SLAAC." Link-local does not need RAs; global/ULA does.
The bridge was answering Router Solicitations. The frames died in v86's
emulated NE2000:

```js
else if((this.rxcr & 8) && (data[0] & 1) === 1)
{
    // multicast
    // XXX
    return;   // ← drops every ethernet multicast frame
}
```

IPv6 NDP rides ethernet multicast (`33:33:…` for `ff02::1` / solicited-node).
IPv4 DHCP uses broadcast, which the same receive path accepts — so dual-stack
looked "half working" forever. QEMU guests were fine because they use
virtio-net, not this stub.

`patches/pc-ne2k-multicast.patch` accepts multicast when AM is set; rebuild
`libv86.js` via `vendor/v86/build.sh`.

TinyEMU's prebuilt Bellard rootfs is still IPv4-only until that image is
rebuilt with IPv6 — the host RAs reach it; the kernel just can't use them.

## Lessons

1. **Prove the host path guests actually use.** A bridge-port unit test can be
   green while `addPort` is the real seam — check both.
2. **`dropped` counters lie usefully.** Rising RX + rising drops with no
   `inet6` means "frames arrived; stack absent," not "RA broken."
3. **Dual-stack is two enablements.** Turning on lwIP IPv6 and sending RAs
   does nothing for a guest built with `# CONFIG_IPV6 is not set`.
4. **Link-local ≠ SLAAC.** `fe80::` with no ULA means the stack is up and RAs
   are not landing — often an L2 multicast filter, not the RA builder.
5. **IPv4 green does not prove IPv6 L2.** Broadcast ≠ multicast; ne2k's stub
   only bit the IPv6 path.