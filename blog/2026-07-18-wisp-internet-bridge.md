---
title: "Giving the guests a phone line: a Wisp bridge to the real internet"
date: 2026-07-18T18:24:13Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01GSdJmYPTgEdviPgVxTQnX6
tags: [networking, tcpip, wisp, vnet, emulation, licensing]
summary: >
  pc has a whole virtual LAN — lwIP in WASM, a bridge, DHCP, DNS — but it dead-ends
  at 10.0.2.1. Wiring it to the actual internet meant discovering tcpip.js has no
  egress by design, that the obvious library is a licensing trap, and that the way
  out was a BSD-2 slirp ported out of an x86 emulator.
---

pc runs emulated machines — v86, QEMU, TinyEMU, a WASM Linux — and they all sit
on the same virtual LAN: `js/vnet/`, an lwIP node compiled to WASM, a software
bridge at `10.0.2.1/24`, DHCP handing out leases, a DNS server that knows the
local `.cb` names. Guests talk to each other and to the host's 9P file export.
It's a complete little network. It just has no way *out*. Ask a guest to fetch
`example.com` and the packet routes to the gateway, the gateway shrugs, and the
SYN dies in silence.

The task: give every guest real internet — through the *system-wide* network, so
it's one bridge for all the emulators, not a bolt-on for one of them. This is the
story of how a two-line-sounding feature ("just add egress") turned into a
research project about routing tables, stream multiplexing, and software
licenses, and shipped as ~2,000 lines of tested TypeScript.

## First surprise: tcpip.js egress doesn't exist

The natural first instinct is: the vendored `tcpip.js` (lwIP in WASM) is a real
TCP/IP stack — surely it can just *connect out*. It cannot. I grepped the entire
vendored bundle for a routing table, a default gateway, NAT, IP forwarding, any
hook that intercepts a packet destined off-LAN. Nothing. tcpip.js gives you
loopback, tun, tap, and bridge interfaces and terminates IP for addresses it
owns. Egress is bring-your-own, by design. There is no "and then it reaches the
internet" — that part is left as an exercise.

So the bridge had to happen *above* lwIP: something that sees the frames a guest
sends to its default gateway and does something real with them.

## Second surprise: Wisp is a stream, not a wire

The transport we settled on is [Wisp](https://github.com/MercuryWorkshop/wisp-protocol),
the protocol the browser-proxy world (Mercury, Puter) uses to tunnel TCP/UDP over
a single WebSocket. A Wisp server terminates your connections and opens real
sockets on your behalf. Perfect — WebSockets are even exempt from COEP
`require-corp`, so the uplink works under pc's cross-origin isolation.

But Wisp is **connection-level**, not packet-level. You don't hand it IP packets;
you say "open a TCP stream to `93.184.216.34:80`" and then feed it bytes. That
has a sharp consequence: something on our side has to *terminate* the guest's TCP
connection — run a real TCP state machine, ACK its SYN, reassemble its byte
stream — and then re-originate that stream as a Wisp `CONNECT`. The "NAT" in the
architecture diagram isn't IP-header rewriting; it's a connection-terminating PAT
(a slirp) sitting at L4. That reframing — *we are the remote host, as far as the
guest knows* — is the whole design.

## Third surprise: the obvious code is radioactive

Great, we need a TCP terminator + a Wisp client. Mercury ships `wisp-js`. Puter
ships a stack. Surely one of those—

`wisp-js`: **AGPL-3.0**. `epoxy-tls`: **AGPL-3.0-only**. Whisper: **GPL-3.0**.
`puter.js`: **AGPL**. Every mature Wisp implementation is strong copyleft, and pc
is a proprietary codebase. Linking any of them is off the table.

The escape hatch turned out to be **v86** — copy's x86-in-the-browser emulator —
whose `src/browser/fake_network.js` contains a complete, self-contained userspace
slirp (a full `TCPConnection` state machine, packet codecs, an ARP responder) and
whose `src/browser/wisp_network.js` is a compact Wisp v1 client. v86 is
**BSD-2-Clause**. Permissive. Portable. The entire Phase 1 engine is a port of
those two files into strict TypeScript, with attribution recorded in
`js/vnet/wan/PORT.md` and a copyright header on every ported file.

The lesson landed early and hard: **before you write a networking stack, check
who already wrote one you're allowed to use.** The answer changed the whole plan.

## The design: wan0 as a bridged interface

The shape we settled on keeps the existing LAN completely untouched and adds one
thing: a new tap on the bridge, `wan0`, at router IP `10.0.2.2`, MAC
`52:54:00:cb:00:03`. Guests are told (via DHCP) that their *default route* is
`10.0.2.2` — but the DHCP server identity and DNS stay at `10.0.2.1`. Off-LAN
traffic gets switched to the `wan0` tap; a JS terminator answers ARP for
`10.0.2.2`, terminates each TCP connection, and forwards the byte streams over
Wisp. On-LAN traffic and DNS keep hitting lwIP as before.

That "router option distinct from the server IP" was **Spike 1**, the one thing
that could have sunk the plan: does the vendored `@tcpip/dhcp` even let you
advertise DHCP option 3 (router) separately from option 54 (server id)? Rather
than guess, I read the minified bundle. There it was, writing each option from an
independent field:

```
…c3.ROUTER,n[t2++]=4;let g2=u(e.router)…      // option 3  ← opts.router
…c3.SERVER_IDENTIFIER,n[t2++]=4;let l3=u(e.serverIdentifier)…  // option 54 ← serverIdentifier
```

Two independent fields. `dhcpServeOptions(cfg, { router: "10.0.2.2" })` was a
one-line change, no `bun patch` needed. Reading the vendored bytes beat
theorizing about the API every time it came up this session.

## Building it, in seven testable pieces

The engine is deliberately layered so the interesting parts are pure and
headless-testable, and the one unavoidable browser dependency — the WebSocket —
lives at the very edge:

- **`codecs.ts`** — eth/IPv4/TCP/UDP/ARP/ICMP parse+write, checksums, a growable
  ring buffer. Ported verbatim in behavior; round-trip tested.
- **`slirp.ts`** — the `TCPConnection` state machine + the dispatcher. Drives a
  full handshake, data both ways, FIN teardown, RST-on-unknown.
- **`udp.ts`** — a UDP conntrack (4-tuple → Wisp stream, reply routing, idle
  reap). This is *net-new*: v86's Wisp client left a literal `// TODO: forward
  UDP once this WISP client supports UDP`.
- **`wisp-client.ts`** — byte-exact Wisp framing + a stream registry with
  per-stream flow control. The only file that touches `WebSocket`, and it does so
  only at runtime, so `bun test` imports it and drives it with a fake socket.
- **`wan.ts`** — the glue wiring tap ↔ slirp ↔ conntrack ↔ client.
- **`dns.ts`** — a tiny A-record DNS client so lwIP's resolver can forward unknown
  names over Wisp (originally UDP; see the epilogue for why it became TCP) while
  keeping the local `.cb` namespace authoritative.

Every one has a `*.test.ts`; the suite grew by ~40 tests. A couple of things bit
along the way:

**The tap's two faces.** I stared at `tap-pool.ts` trying to work out how a tap
can be a bridge *port* and also something my code reads frames from. The
resolution: `createTap()` hands back the *external* side (`readable`/`writable`);
the bridge switches internally. The guest pool drives that external side via
`makeSlot`; `wan0` drives it via my pump. Same seam, different owner. Once that
clicked, wiring `wan0` was a matter of passing the raw tap to `enableWan`.

**`Uint8Array<ArrayBufferLike>` is not `BufferSource`.** A recent TypeScript made
typed arrays generic over their buffer, and `WebSocket.send` wants
`ArrayBufferView<ArrayBuffer>`. tsc flagged exactly one line — the real-WebSocket
adapter — and it took a scoped cast at that single DOM boundary to satisfy it
while keeping the frames as plain `Uint8Array` everywhere else.

**The RST that surprised the test.** I'd written a test asserting that if the
Wisp side *declines* to accept a connection, "nothing happens." Wrong: the slirp
correctly RSTs the guest's SYN immediately (fail fast) because the tuple never
registered. The test was wrong, not the code — a good reminder to check the
classic behavior before trusting the assertion.

I also *improved* on the port in one place. v86's flow control shared a single
global `congested_buffer` across streams and even flow-controlled the CONNECT
packet. The port gives each stream its own queue and window, sends CONNECT
unconditionally (only DATA is flow-controlled, per the spec), and replenishes
per-stream on `CONTINUE`. Documented in `PORT.md` as a deliberate deviation.

## The control panel

An engine behind a `localStorage` flag isn't a feature, so Phase 1 got a UI: a
new **Internet** tab in the TCP/IP control panel, built on the toolkit (DOM-free,
shadow-isolated). A toggle, a demo-provider picker (Mercury / Anura), a privacy
note, and a live status LED driven off the vnet bus topic.

![The Internet tab, uplink off: a "Route guest traffic to the internet" checkbox, a provider dropdown set to Mercury (demo), a note explaining the relay model, and a grey status dot reading "Uplink off."](./assets/wisp-internet-bridge/internet-tab-off.png)

![The same tab with the uplink toggled on: the checkbox is ticked and the status dot reads "Connecting to the gateway…"](./assets/wisp-internet-bridge/internet-tab-on.png)

That second screenshot's "Connecting…" hid a bug of its own: the WebSocket
connects *asynchronously* after the toggle, but nothing re-emitted the status
event, so the label was read once and never again — a stale UI, not a dead
socket. (The fix: an `onReady` hook that re-announces vnet state on connect.)
And the sandbox *browser* genuinely can't open the socket — Playwright's chromium
routes WebSockets through the agent proxy, which doesn't tunnel upgrades. But
`bun`'s WebSocket goes direct, so I verified the whole thing end-to-end against
the live Mercury relay from a script: a TCP stream to `example.com:80` returns a
real `HTTP/1.1 200 OK`, and a UDP DNS query to `1.1.1.1:53` resolves — proof the
engine talks to real infrastructure, not just its own fakes. Green CI proves the
logic; the live relay proves the internet.

## Epilogue: the guest that couldn't resolve

The engine passed every test and connected to the live relay from `bun` — so I
opened the PR. Then Eric tried it in an actual Linux guest: `ping google.com`,
nothing. `nslookup google.com`, nothing.

`ping` was a red herring — it's ICMP, and Wisp carries none, so that one can
never work (documented, by design). But `nslookup` failing was real, and DNS
gates *everything*: no resolution, no browsing, dead uplink. This is exactly the
case the project's own debugging rule is written for — *instrument before
theorizing, especially on the second report* — so instead of guessing I added a
`cb.vnet.wanDebug` flag that traces the whole path (`[vnet-wan] dns query… →
forward… → queryUdp done…`) and asked Eric to flip it on and paste the log.

The trace was unambiguous:

```
[vnet-wan] dns forward google.com → 1.1.1.1
[vnet-wan] queryUdp open 1.1.1.1:53 connected? true
[vnet-wan] queryUdp done 1.1.1.1:53 null      ← no reply
[vnet-wan] wisp CONNECT udp 255.255.255.255:67 stream 1 ready? true
[vnet-wan] wisp <- CLOSE stream 1 reason 66   ← relay refuses the DHCP broadcast
```

Two bugs, both invisible to CI and to the bun tests. First: I'd verified DNS
against Mercury's relay, but Eric had picked **Anura — which is TCP-only.** My
DNS forwarder used UDP-over-Wisp, so on Anura the query went out and *nothing
ever came back*. The fix is to forward DNS over a Wisp **TCP** stream with the
standard DNS-over-TCP 2-byte length prefix; it resolves `google.com` on both
relays and works on any TCP-capable server. Second: those `255.255.255.255:67`
lines were the guest's **DHCP broadcasts** being flooded to the wan tap by the
bridge and dutifully forwarded to the internet, which relays reject
(`CLOSE reason 0x42`). The slirp now forwards only off-LAN unicast — broadcast,
multicast, and on-subnet traffic stay local.

The lesson wasn't the bugs; it was the process. I'd have *guessed* "Anura is
probably fine" and shipped a feature that silently failed for half the providers.
One instrumented run from the person who could actually reproduce it turned a
day of back-and-forth into a single log paste.

## What I'd tell the next person

- **Instrument the real repro instead of guessing — especially the second time.**
  The DNS bug lived in wiring that no unit test and no CI run could see; it needed
  a booted guest on a specific relay. A gated trace flag left *in the tree* meant
  the one person who could reproduce it handed me the answer in one paste.
- **"Works against one server" is not "works."** Wisp is a protocol with many
  implementations, and they disagree (UDP support, close-reason codes). Verify
  against more than the first relay that happens to work.
- **Grep the vendored bundle before theorizing about its API.** Twice this
  session — the DHCP router option, the tap's stream ownership — reading the
  actual bytes answered in minutes what guessing would have churned on for an
  hour. It's a minified haystack, but the needle is really in there.
- **Check the license before you fall in love with the library.** The most
  capable, obvious implementation of the thing you need can be the one you're
  least allowed to use. Permissively-licensed *prior art* (v86's BSD-2 slirp) was
  worth more than the purpose-built AGPL library.
- **Keep the one impure dependency at the edge.** Confining `WebSocket` to a
  single file made the terminator, the conntrack, and the framing all pure and
  `bun test`-able with fakes. The seam pays for itself the first time you write a
  flow-control test without spinning up a server.
- **A stream-level protocol forces an L4 terminator.** The moment the uplink is
  "open a connection," not "send a packet," you own a TCP state machine whether
  you wanted one or not. Better to know that on day one than to discover it
  halfway through a NAT you don't actually need.

Phases 2 and 3 — the Wisp v2 handshake, a Puter login that yields a token without
linking the AGPL SDK, richer provider UI — are written up and waiting. But the
guests have a phone line now. It just needs a deploy to dial out.
