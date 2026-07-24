---
title: "IPv6 finally lands in the virtual TCP/IP stack"
date: 2026-07-24
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f93e8-d8d6-7f55-8418-1ee68f16a363
pr: https://github.com/codebutler/pc/pull/744
tags: [networking, ipv6, lwip, wasm, wisp, vnet]
summary: >
  The guest LAN and wan0 uplink were IPv4-only by design. Dual-stack meant
  teaching both layers — the userspace slirp codecs and the vendored lwIP wasm —
  to speak IPv6 without breaking the existing JS ABI.
---

The June guest-networking design had a one-line non-goal: "No IPv6." That was
the right call for v1 — get DHCP, DNS, and a Wisp uplink working on IPv4 first.
Months later the stack is real enough that the missing ethertype started to
matter. Guests ask for AAAA. The codecs already declared `ETHERTYPE_IPV6 =
0x86dd` and then ignored it. Upstream v86's fake network logged
`"Unimplemented: ipv6"` and moved on. So did we, until today.

## Two stacks, one gap

pc's "virtual TCP/IP" is two cooperating pieces:

1. **Vendored tcpip.js / lwIP** — the LAN switch, DHCP, DNS, and the wan0 TUN
   that forwards off-LAN packets.
2. **The wan0 slirp** — a userspace L4 terminator ported from v86 that turns
   those packets into Wisp streams.

IPv6 has to work in *both*, or it works in neither. An IPv6 SYN that lwIP can't
forward never reaches the slirp. A SYN the slirp can't parse never becomes a
Wisp CONNECT. The design doc's non-goal had quietly become a seam across the
whole path.

## The easy half: codecs and the slirp

The codecs already had the ethertype constant. Filling it in was the
straightforward part of the day: parse/write a 40-byte IPv6 header, teach
TCP/UDP checksums the IPv6 pseudo-header (RFC 8200 — length is 32 bits, and a
zero UDP checksum is illegal), and add ICMPv6 so we can answer Neighbor
Solicitation for the router.

`TCPConnection` grew an `ipVersion: 4 | 6` and stopped hardcoding
`ETHERTYPE_IPV4` in every reply. Tuple keys and Wisp hostnames go through
`formatIp()`, which compresses `2001:0db8:0000:…:0001` to `2001:db8::1` the way
a CONNECT hostname expects.

NDP was the one protocol we had to invent rather than port — v86 never got
there. A Neighbor Solicitation aimed at our router ULA gets a Neighbor
Advertisement with the Router/Solicited/Override flags and a Target Link-Layer
Address option. Same job ARP does for IPv4; different packet.

DNS learned AAAA in the same pass. The old comment in `dns.ts` said "AAAA falls
through to NXDOMAIN so the guest retries with A (egress is IPv4)." That sentence
is now a lie we deleted.

## The hard half: lwIP without an ABI break

Upstream tcpip.js is explicitly IPv4-only. `LWIP_IPV6` is off. The Makefile
compiles `CORE4FILES` and not `CORE6FILES`. Interface create APIs take an IPv4
CIDR. There's an open upstream issue (#25) titled "IPv6 support?" with the
answer "on the roadmap."

We already rebuild `vendor/tcpip.wasm` from source (pc#433, pc#714). So the
lever was another wasm patch — `0006-lwip-enable-ipv6.patch` — that flips
dual-stack on **without** changing the JS surface `tcpip.mjs` exposes:

- Enable `LWIP_IPV6` + `LWIP_IPV6_FORWARD`, compile CORE6FILES.
- Every interface that gets an IPv4 address also gets ULA
  `fdcb:0:0:2::<last-octet>` (mirrors `10.0.2.0/24`) plus a link-local on
  ethernet netifs.
- A `LWIP_HOOK_IP6_ROUTE` sends non-ULA destinations out the wan0 TUN — the
  IPv6 analogue of the IPv4 `/0` catch-all.
- Fix `tcp.c` / `udp.c` / `icmp.c` for dual-stack `ip_addr_t` (the callback
  signatures that compiled fine as IPv4-only and exploded the moment IPV6 came
  on).

The wasm grew from ~95 KB to ~135 KB. Every existing IPv4 regression
(`tap-pool`, the pc#714 integration suite) still passes against it.

## What still isn't free

lwIP receives Router Advertisements; it does not *send* them. Guests won't
SLAAC onto `fdcb:0:0:2::/64` until something emits RAs — static config works
today (`ip -6 addr add` + a default via `fdcb:0:0:2::1`). That's the honest
follow-up: a small RA sender on the bridge, or wait for upstream tcpip.js to
grow a real IPv6 API and stop hardcoding the ULA in C.

## Lessons

- An ethertype constant with no parser is a TODO wearing a coat. The unused
  `ETHERTYPE_IPV6` was the breadcrumb.
- Dual-stack in lwIP is not a one-line `#define`. The moment `ip_addr_t`
  becomes a tagged union, every callback you wrote against `ip4_addr_t` is a
  type error — and the JS API that still only speaks IPv4 is fine if the C shim
  drops IPv6 datagrams at the edge.
- Hardcoding a ULA mapping from the IPv4 last octet is a cheat that preserves
  the ABI. Cheats that keep `tcpip.mjs` untouched are worth more than elegant
  APIs you can't ship without a rebundle.
- Test the real wasm. The codec unit tests would have been green with a
  broken route hook; `tap-pool` + the integration suite are what proved IPv4
  didn't regress when CORE6FILES landed.
