---
title: "Guests curl Surf over a synthetic IPv6"
date: 2026-07-24
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-2f1ad8f8-7b52-47ed-94ff-421befcbf1c1
pr: https://github.com/codebutler/pc/pull/748
tags: [networking, ipv6, vnet, p2p, surf, net-web]
summary: >
  Stock IPv6 guests reach key-addressed peer Surf sites through a dumb
  cb6 gateway; apps own the protocol via a new manifest proxy: field.
---

Dual-stack landed earlier today: guests SLAAC under `fdcb:0:0:2::/64` and
the wan0 TUN can speak IPv6 to clearnet. The next itch was obvious — once a
guest has a real stack, why shouldn't `curl` open a friend's Surf page?

The wrong answer is stuffing Trystero into the guest. The right answer looks
boring from the guest's chair: ordinary HTTP to an IPv6 literal or a DNS
name. Everything interesting happens on the host.

## Dumb gateway, smart plugins

We almost built a second host service next to 9P and `/Ctl` that knew about
net-web. That would have meant `js/vnet/` importing `js/net-web/` — the same
cross-layer smell that makes every "just one more special case" hard to
unwind.

Instead the gateway stays dumb. New tree: `js/vnet/proxy/`. It owns:

- prefix divert for `fdcb:0000:0009::/48` (the **cb6** sink — not the LAN ULA),
- TCP terminate on the wan0 TUN path **before** any Wisp CONNECT,
- dest → truncated key, port → plugin,
- DNS for plugin zones.

Protocol behavior lives in apps. Server declares:

```ts
proxy: {
  identity: "net-fs",
  listen: [
    { port: 80, protocol: "http" },
    { port: 8080, protocol: "http" },
  ],
  dns: { zone: "surf.internal" },
  module: () => import("../../net-web/proxy.ts"),
},
```

Same seam as `scripting:`: eager ports/DNS, lazy module, must load without
`create()` or opening a window. vnet never imports net-web.

## The name is a lie (on purpose)

First draft of guest DNS was `alice.surf.internal` → look up Alice in the
lobby. That couples naming to discovery and collapses when the lobby is
wrong or absent.

Locked form: `alice-<fullkey>.surf.internal`. The resolver **ignores** the
display prefix and extracts the trailing 32-hex pubkey. Bare `alice.surf.internal`
is NXDOMAIN. Optional `<fullkey>.pk.surf.internal` and raw `[v6]` still work.
The IPv6 itself only embeds a truncation (H2 under the `/48`); full identity
rides in the Host header / DNS label, and `matches()` RST's collisions.

Discovery stays lobby-backed through this PR, but every fetch goes through
`resolvePeer(pubkey)` so a later pubkey-rendezvous can swap under that seam
without touching cb6 or DNS again.

## Divert, not another listen

cb6 destinations ride the same `/0` TUN as clearnet wan0. The bug class we
had to avoid: treating them as uplink and opening a Wisp CONNECT to a
synthetic ULA (SSRF-shaped nonsense). Divert is one early return in
`onTcpConnect` — `tryHandleCb6Tcp` — documented in `js/vnet/proxy/DIVERT.md`.
When uplink is off but bindings exist, a cb6-only sink still terminates the
TUN so guests aren't waiting on Wisp for P2P.

## What shipped

Settings → TCP/IP → LAN now has a **P2P proxy** group: Server on `:80`/`:8080`,
zone `surf.internal`, identity `net-fs`, ready when vnet is up. Debug with
`localStorage["cb.vnet.cb6Debug"]="1"`.

![TCP/IP LAN tab showing P2P proxy bindings for Server on ports 80 and 8080](./assets/cb6-guest-p2p-proxy/settings-p2p-proxy.png)

Guest e2e still wants a real dual-peer / PR-preview session (this sandbox
can't prove Trystero + guest together). The unit path is green: addressing
goldens, registry conflicts, divert handshake, DNS AAAA, HTTP framing.

## Lessons

1. **Keep the gateway dumb.** Manifest thunks beat a vnet→app import every
   time you want a second protocol.
2. **Put the full key in the name**, not the hope that a roster stays true.
3. **Same TUN, different policy.** Reuse the slirp TCP SM; never reuse the
   Wisp open for sink prefixes.
4. **Leave a swap point.** `resolvePeer` is three lines today and the whole
   M8 rendezvous story later.
