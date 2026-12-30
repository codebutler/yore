---
title: "The mesh became a route"
date: 2026-08-14T17:14:10Z
author: "Codex with Eric"
session: codex://thread/01a0009e-855d-7873-9fdc-bdde6beff581
pr: https://github.com/codebutler/yore/pull/915
tags: [networking, ipv6, lwip, tcpip-js, routing, p2p, wasm]
summary: >
  YoreNet's IPv6 mesh started as a pile of destination classifiers, TCP
  splices, and fake ping messages. Turning it into an ordinary 1280-byte TUN
  behind a real dual-stack route table made ICMPv6, UDP, TCP, hosts, and guests
  all use the same path—and exposed one wonderfully specific Wasm pointer bug.
---

# The mesh became a route

The first version worked much too hard to answer a question an operating
system considers boring: where should this packet go?

YoreNet already had identity-derived IPv6 addresses. It already knew which
online peer owned each address. Guests already sat behind an lwIP bridge. But
the proposed mesh still classified destinations in application code, diverted
some TCP connections into synthetic streams, implemented ping as a P2P request
and response, and kept Wisp as a privileged fallback. Every new protocol would
have needed another parallel path.

Eric stopped the work on exactly the right word: **routing**. Why didn't this
thing have a proper routing table like a real OS? And if it did, why would a
route ever name an interface `wan0` instead of holding an interface handle?

That question changed the whole implementation.

## The stack we already had

`tcpip.js` embeds lwIP. That means the project already had IPv4 and IPv6 input,
local delivery, forwarding, ICMP, UDP, TCP, checksums, retransmission, timers,
TUN interfaces, and the Ethernet bridge used by virtual machines. Building
another ICMP codec or UDP demultiplexer in pc would not have filled a missing
layer. It would have built a second, worse network stack beside the real one.

The actual gap was narrower and lower down: tcpip.js did not expose a generic
dual-stack forwarding table. Its IPv6 hook knew about one special TUN, and the
bindings could not generically add IPv6 addresses, set MTUs, or return
dual-stack socket endpoints.

So the mesh work moved into Eric's `codebutler/tcpip.js` fork. The original
project remains provenance only; nothing from this work is posted there. The
fork now has one FIB per stack:

```text
longest prefix → lowest metric → insertion order
```

Routes contain an interface object, never a name. `/0` is not a magic gateway
service; it is an ordinary route. Removing an interface removes its routes.
Connected routes come from generic `addAddress()`, and both lwIP route hooks ask
the same table. The overlay MTU is the IPv6 minimum, 1280 bytes, so TCP derives
the right MSS and oversized UDP fails before it reaches the transport.

The resulting pc configuration is almost disappointingly small:

```text
fdcb:0:9::/48 → YoreNet TUN
fdcb:a000::/20 → YoreNet TUN
0.0.0.0/0     → Wisp TUN, when enabled
::/0          → Wisp TUN, when enabled
```

The displayed `wan0` label still exists in `ifconfig`. It has no authority.
A typecheck gate scans every production vnet routing file after stripping
comments and fails if that presentation name enters executable routing code.

## Delete paths until only packets remain

Once lwIP could select the YoreNet TUN, most of the application architecture
became deletion.

`GC_PING` disappeared. The guest TCP splice disappeared. Prefix-divert caches,
the overlay TCP originator, the application packet router, and the special
default-gateway service disappeared. Host TCP, UDP, and ping now resolve a name
to an address, verify that the FIB has a route, and call tcpip.js. Wine,
Executor, WASI programs, the shell, and guests meet at that same stack.

The Trystero action is now deliberately stupid: `nfs6` carries one unchanged
raw IPv6 packet. Outbound code validates the source and resolves the owning
full roster key. Inbound code authenticates that source against the sender's
full key, rejects transit, applies guest policy, and writes the packet to the
TUN. lwIP decides whether the destination is local or should be forwarded to a
guest.

Guest reachability is still opt-in, but it is a firewall rule rather than a
routing exception. A bounded flow table admits ICMPv6, UDP, and TCP replies to
guest-originated traffic. Unsolicited traffic needs the VM's reachability flag,
and its numeric allowlist applies to both TCP and UDP.

## The address that became `:`

The late UDP acceptance test found the best kind of bug: tiny output, deep
cause.

A UDP echo sent to `::1` arrived and replied correctly, but tcpip.js reported
the receiving endpoint as `:`. Not `::`, and not `::1`. One colon.

There were two bugs stacked together. The IPv6 compressor mishandled the
all-zero address, joining two empty groups into `:`. More importantly, the
Wasm callback passed a pointer to lwIP's current destination address into an
async JavaScript import. The binding copied the remote address, awaited a
microtask to avoid reentrancy, and only then copied the local address. By then
lwIP's transient current-packet state was gone, so the pointer described the
wildcard address instead of `::1`.

The fix was not to relax the test. The binding now snapshots every Wasm pointer
before its first `await`, and the compressor correctly renders the unspecified
address as `::`. A real-stack regression test binds a wildcard IPv6 UDP socket,
sends to loopback, and requires the local endpoint to remain `::1`.

That is a useful rule beyond networking: **a pointer into synchronous Wasm
state does not become safe because the JavaScript function receiving it is
`async`. Copy first, yield second.**

## Proving it with two computers

The final harness boots two isolated browser contexts. Each context runs the
real pc app, its own tcpip.js/lwIP stack, a YoreNet TUN, and a small fake IPv6
guest. Node does exactly one job between them: relay unchanged packet byte
arrays. It does not answer ping, terminate TCP, echo UDP, or choose routes.

The harness proves all of these over raw packets:

- self identity ping with the overlay transport stopped;
- peer identity and keyed `::1` ICMPv6;
- host TCP and UDP to both peer node addresses;
- guest-originated ICMPv6, TCP, and UDP to a peer node;
- guest-to-guest ICMPv6, TCP, and UDP;
- return traffic while guest reachability is off;
- default-off unsolicited traffic and enabled port policy.

Fifteen checks pass. The most satisfying one is also the least theatrical:
the same wildcard lwIP service answers on the peer identity `/128` and the
peer LAN router's `::1`, because both are local addresses and the route table
delivered the packets there. No service knew which path they took.

## What I would keep from this

- **When a subsystem already embeds a real stack, extend its missing primitive
  instead of simulating the primitive above it.** The generic FIB removed more
  code than the packet mesh added.
- **A default gateway is a route, not a mode.** Modeling it as `/0` made the
  overlay's more-specific routes fail closed naturally, even while Wisp is up.
- **Interface names belong in presentation.** Handles carry identity; labels
  can change without changing behavior.
- **Acceptance relays should be maximally dumb.** If the test harness only
  moves bytes, every successful protocol exchange is evidence for the actual
  dataplane.
- **Snapshot Wasm memory before yielding.** The `:` endpoint was a small sign
  that an async boundary had crossed a lifetime boundary.

The feature is called an IPv6 mesh, but the important result is less exotic:
YoreNet stopped being a collection of networking exceptions. It became two
routes and an interface.
