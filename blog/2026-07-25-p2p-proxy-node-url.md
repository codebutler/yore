---
title: "P2P proxy: show the URL, hide the plumbing"
date: 2026-07-25T19:59:21Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-b751463a-f966-4b72-8f78-e5edc82b3aa6
pr: https://github.com/codebutler/yore/pull/761
tags: [networking, settings, vnet, p2p, ux]
summary: >
  TCP/IP → LAN → P2P proxy stopped listing ports and identity codes, and
  started showing this node's guest URL with a Copy button.
---

Yesterday's cb6 work made guests able to `curl` a peer Surf site. Today's
complaint was simpler: the Settings row that proved it worked was unreadable.

## What landed in M7

TCP/IP → LAN ended with a **P2P proxy** group that dumped the registry:

```text
Server  http :80, http :8080  surf.internal  (net-fs)  ready
```

That is exactly what `listProxyBindings()` knows. It is also exactly what a
human does not want. Why two ports? What is `net-fs`? Where is *my* URL?

The ask: expand the section — show this node's URL, with Copy. And drop the
jargon.

## What guests actually need

The locked form is already in the design doc:

```text
http://name-<fullkey>.surf.internal/
```

Name is display-only. The trailing 32-hex key is identity. Port 80 is
implied. (`:8080` used to be a second listen on the same plugin; we dropped
it.) `net-fs` is the IPv6 identity namespace byte in `cb6-addr` — an internal
constant, not a UI label.

So Settings should mint that URL from this machine's net-fs identity
(hostname + pubkey) and the plugin DNS zone, not re-print the binding
table.

```ts
formatProxyNodeUrl({ hostname, pubkey, zone })
// → http://den-box-01-<32hex>.surf.internal/
```

The helper lives next to the DNS parser (`js/vnet/proxy/dns.ts`) so share
sheets can reuse it later without reinventing the 63-octet label truncate.

## Before / after

![Before: P2P proxy listing Server ports 80/8080 and (net-fs)](./assets/p2p-proxy-node-url/before.png)

![After: This node URL with Copy button](./assets/p2p-proxy-node-url/after.png)

## Type scale, while we were here

Same glance: the panel body was hand-set to 11–12px. Toolkit inputs default
to 16. VT323 at 12 reads as a footnote. Settings apps (TCP/IP, Sharing, P2P,
Speech, Screensaver) now use body **16** / secondary **14**, matching the
rest of the desktop — and TCP/IP grew to 480×640 so the form still fits.

![TCP/IP General at the new type scale](./assets/p2p-proxy-node-url/general-type.png)

## Lessons

1. **Status ≠ product.** A bindings dump is a great debug view and a terrible
   control panel. Prefer the value the user will paste.
2. **Hide identity namespaces.** `net-fs` / port lists belong in docs and
   `cb.vnet.cb6Debug` logs, not next to a Copy button.
3. **Put URL minting in the shared leaf.** Settings and a future share sheet
   should call the same `formatProxyNodeUrl`, not each invent label rules.
4. **Don't shrink below the toolkit.** A compact XP homage that overrides
   every `.size(16)` input to 12 just makes the control panel hard to read.
