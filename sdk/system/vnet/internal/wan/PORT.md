# wan0 uplink — provenance & attribution

The wan0 Wisp uplink (`sdk/system/vnet/internal/wan/`) is built in part from code ported out of
**v86** — an x86 emulator whose userspace "fake network" is a self-contained
TCP/IP slirp + Wisp client. v86 is **BSD-2-Clause** licensed (permissive), so
this code may be adapted into pc. The AGPL/GPL Wisp implementations (Mercury's
`wisp-js`/`epoxy`/`Whisper`, Puter's `puter.js`) were **deliberately not used** —
see the plan's "Global Constraints".

## Upstream

- Project: **v86** — <https://github.com/copy/v86>
- Branch: `master`, fetched **July 2026** (no pinned SHA — GitHub API was out of
  scope for this session; re-pin from the raw files if exact provenance is
  needed).
- License: **BSD-2-Clause**, "Copyright (c) 2012, The v86 contributors" (full
  text below).
- Files ported from:
  - `src/browser/fake_network.js` — packet codecs + the `TCPConnection` slirp.
  - `src/browser/wisp_network.js` — the Wisp v1 client framing.

## What was ported, and into what

| pc file          | ported from       | notes                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codecs.ts`      | `fake_network.js` | `parse_/write_` eth/ipv4/ipv6/tcp/udp/arp/icmp(v6), `calc_inet_checksum`, `GrowableRingbuffer`, `create_eth_encoder_buf`, `make_packet`, plus net-new `formatIp` / NDP helpers. Converted to strict TS + camelCase; **dropped** the DHCP/DNS/NTP sub-protocol codecs. IPv6 is net-new over upstream (which only logged "Unimplemented: ipv6"). |
| `slirp.ts`       | `fake_network.js` | `TCPConnection` (full state machine, dual-stack), `handle_fake_tcp` → `handleTcp`/`handleTcp6`, `arp_whohas` → `handleArp`, plus NDP Neighbor Solicitation → Advertisement for the router IPv6.                                                                                                                                                |
| `wisp-client.ts` | `wisp_network.js` | `WispNetworkAdapter` framing (`send_wisp_frame`/`process_incoming_wisp_frame`), the stream registry + congestion window.                                                                                                                                                                                                                       |

## What changed vs. upstream

**Trimmed** (lwIP already owns the LAN, so the slirp must NOT answer these):

- `handle_fake_dhcp` / `handle_fake_dns` (+ DoH) / `handle_fake_ntp` /
  `handle_udp_echo` — the vendored `@tcpip/dhcp` + `@tcpip/dns` serve these on
  the bridge gateway (10.0.2.1). The wan0 slirp only terminates off-LAN flows.
- **ICMP** (`handle_fake_ping`) — Wisp carries no ICMP, so faking a ping reply
  would falsely signal reachability. Pings to the gateway / internet get no
  reply; TCP + UDP work. (Documented deviation.)
- The proxy-ARP **masquerade** in `arp_whohas` — v86 answers ARP for a whole
  subnet because its VM ARPs for real destination IPs directly. wan0 is instead
  a bridged host advertised as the DHCP default route (option 3 → 10.0.2.2), so
  `handleArp` answers **only** for our own gateway IP. Answering for 10.0.2.1
  (lwIP) or 10.0.2.100+ (other guests) would poison the bridge.
- The v86 `bus`/`Module` plumbing, `fake_tcp_connect`/`fake_tcp_probe` (outbound
  initiation is unused on the inbound-only uplink; `TCPConnection.connect()` and
  the SYN_SENT/SYN_PROBE branches are retained for fidelity but never driven).

**Added** (net-new over v86):

- **IPv6** — codecs parse/write IPv6 + ICMPv6; the slirp terminates IPv6 TCP/UDP
  (same state machine, dual-stack ethertype), answers NDP Neighbor Solicitation
  for the router ULA, and formats compressed IPv6 hostnames for Wisp CONNECT.
  wan.ts wraps raw IPv6 TUN packets with ethertype `0x86DD`. DNS forwards AAAA.
  Guests SLAAC via Router Advertisements from the lwIP bridge (wasm patch 0007),
  not from this slirp — wan0 is a TUN and does not emit RAs.
- **UDP over Wisp** — v86's Wisp `send()` left an explicit "forward UDP once the
  client supports UDP" TODO. `wisp-client.ts` adds the UDP stream type (CONNECT
  streamType `0x02`); `udp.ts` is a full UDP conntrack (4-tuple → stream, reply
  routing, idle reap); `slirp.ts` gains the UDP extract (`onUdpDatagram`) +
  reply inject (`deliverUdp`).
- **Correct per-stream flow control** — upstream shared a single global
  `congested_buffer` and flow-controlled CONNECT; the port gives each stream its
  own queue + window, sends CONNECT unconditionally, and replenishes per-stream
  on CONTINUE.
- **Stream teardown on socket drop** + a clean stream API.
- The whole **Wisp v2 handshake** (net-new; not in v86, which is v1-only) —
  `wisp-client.ts` implements the INFO/PROTOEXT exchange, the password-auth
  extension, MOTD, and graceful v1 fallback, per the MercuryWorkshop
  [v2 spec](https://github.com/MercuryWorkshop/wisp-protocol/tree/v2). Written
  from the spec, not ported.
- `dns.ts` — a minimal A-record DNS client so lwIP's DNS server can forward
  unknown names over Wisp (local `*.internal` names stay authoritative).
- `providers.ts` — the gateway provider registry. The two demo relays are v1;
  the **Puter** provider exchanges a user-supplied API token for a live relay via
  Puter's public `POST /wisp/relay-token/create` and connects with the v1
  token-in-path URL. This CALLS Puter's public HTTP/WS API only — no Puter code is
  copied or linked (their networking reference is Apache-2.0 in any case), so the
  BSD-2 "not AGPL puter.js" constraint holds.

Each ported source file carries a short attribution header pointing back here.

---

## BSD-2-Clause license (v86)

```
Copyright (c) 2012, The v86 contributors
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## Guest TCP half-close

A guest FIN ends the guest's writes. The WAN adapter acknowledges it and keeps
receiving Wisp data until the relay closes or the flow has been idle for 30
seconds (checked by the periodic WAN reaper). Incoming reply data refreshes
that window. A guest reset still closes the Wisp stream immediately.

The supported Wisp v1 and v2 paths only have a full stream CLOSE. The remote
server therefore receives no write-side EOF at guest FIN. A server that waits
for EOF before replying cannot send a response back through the stream before
the idle reaper closes it.
