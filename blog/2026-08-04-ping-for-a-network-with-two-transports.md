---
title: "ping, for a network where ICMP only covers half the map"
date: 2026-08-04T14:31:07Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01XeM6JJcNJw1zrRR4NghqPb
tags: [terminal, networking, vnet, p2p, yore6]
summary: >
  The Yore Shell gets a ping command that spans both halves of Yore's network:
  real ICMP through the lwIP stack for the internal IPv4 LAN, and an
  application-level echo over the P2P bridge for keyIds and yore6 IPv6
  addresses — because ICMP literally cannot cross that bridge.
---

The ask sounded like one command: give the Yore Shell a `ping` that can ping
a keyId, an internal IPv4 address, and an IPv6 address — including the P2P
gateway. The catch is that on Yore those aren't three spellings of one
network. They're two different networks wearing one address plan, and only
one of them speaks ICMP.

## Two transports under one prompt

The IPv4 half was almost free. The vnet (`js/vnet/`) is a real lwIP stack
compiled to wasm, and it turned out `js/vnet/index.ts` already had a
`ping()` export — real ICMP echo sessions, shipped with zero callers,
sitting there like a tool still in its shrink wrap. It only returned a
boolean, though, while the underlying tcpip.js reply carries a
`roundTripTime` the whole time. A small `pingEcho()` now surfaces
`{ rttMs }`, and the old boolean `ping()` became a one-line wrapper.

The other half can't work that way. Peers on the yore6 overlay —
`fdcb:0:0:9::/48` identity addresses, `fdcb:a000::/20` keyed-LAN prefixes
(landed literally this morning in #828) — are reachable over a Trystero
room that splices **TCP streams** across pcs. There is no IP layer between
two pcs, so there is nothing to carry an ICMP echo. Any `ping` to a peer
has to be an application-level round-trip, and the honest move is to label
it as one rather than cosplay as ICMP.

The net-fs guest-connect engine already had exactly the machinery an echo
needs — correlation ids, per-peer scoping, timeouts — for its `open` and
`resolve` messages. Two new protocol kinds, `GC_PING`/`GC_PING_RESP`, plus
~30 lines in the engine, give a measured round-trip to any roster peer. The
command prints those replies with an explicit `(p2p)` tag and a header that
says whose gateway is answering:

```
$ ping fdcb:a1fc:4e88:12e8::1
PING fdcb:a1fc:4e88:12e8::1 (fdcb:a1fc:4e88:12e8::1): p2p echo via this pc (loopback)
reply from fdcb:a1fc:4e88:12e8::1: seq=0 time=0.130 ms (p2p)
```

Resolution reuses the address plan's own guarantees: a sink address's
8-byte key hint is confirmed with `matches()` against the full roster key,
and a keyed-LAN prefix resolves through the same fail-closed 40-bit logic
the TCP divert uses (`resolveByLanPrefixIn`) — two colliding prefixes are
an error, never a guess. One deliberate gap: a guest address under *our
own* prefix is refused with "guest addresses are not pingable (the bridge
carries TCP only)". There's no ICMPv6 path to a local VM, and a faked
reply would be exactly the kind of synthetic traffic this repo bans.

## The loopback that answered into the void

The one real bug of the session was in the SELF path. Pinging your own
keyId routes through the network layer's loopback sentinel — a `Symbol` —
and the engine scopes peers by `String(peerId)`. Send a `GC_PING` to
`SELF` and the engine's *reply* goes to the string
`"Symbol(yore.network.self)"`, which Trystero dutifully targets at a peer
that does not exist. Requests in, replies into the void. Nothing had ever
noticed because the existing GC verbs (`open`, `resolve`) are only ever
sent to real roster peers.

The fix is a two-line mapping in the live wiring: if the engine's reply
target stringifies to the sentinel, hand the actual `SELF` symbol back to
`sendGc`. With that, `ping <your-own-key>` does a genuine round-trip
through the JSON encode/decode loopback path — 0.1–0.6 ms of real work,
not a synthesized answer.

## Did lwIP answer for itself?

The open question for the ICMP half was whether pinging the gateway's own
address (10.0.2.1) works at all — `hostConnect` carries a warning that
lwIP won't TCP-handshake with itself, so its echo path was suspect too. A
headless Chromium probe settled it: the stack answers its own address just
fine (23–100 ms, wasm scheduling included), and an address with no host
behind it times out honestly. Real terminal, real keystrokes, all three
target families:

![The Yore Shell terminal running ping against gateway.internal (ICMP), a
32-hex keyId, and a keyed-LAN IPv6 address, each with replies and
statistics](./assets/ping-command/ping-terminal.png)

## Lessons

- **Look for the tool already in the box.** The ICMP session API existed,
  unused, one file away from where the feature needed it. The whole IPv4
  half of `ping` was "return the RTT the library already measured".
- **When a transport can't do the thing, say so in the output.** `(p2p)`
  tags, "via <hostname>" headers, and a hard error for unreachable guest
  addresses cost a few strings and keep every reply meaning what it says.
- **Loopback paths need their own test.** Any protocol that scopes peers
  by `String(peerId)` will silently break the day a `Symbol` sentinel
  walks in. The reply direction is the one nobody exercises.
