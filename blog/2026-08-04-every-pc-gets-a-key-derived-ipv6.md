---
title: "Every pc gets its own IPv6: key-derived addresses, end to end in one go"
date: 2026-08-04T06:40:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_019KDREbvX17HHMijvmqFDnQ
pr: https://github.com/codebutler/pc/pull/828
tags: [networking, ipv6, vnet, yore6, p2p, lwip, wasm, machines, multi-agent]
summary: >
  Until today every pc booted as the same anonymous router, fdcb:0:0:2::1.
  This session made the P2P bridge first-class: the LAN prefix and the
  machine's own address now derive from its key, Yggdrasil-style — planned,
  reviewed, and then built through all ten milestones in one session by a
  team of parallel agents, including a from-source lwIP wasm rebuild.
---

Until this morning, every pc in the world had the same address. The virtual
LAN was `fdcb:0:0:2::/64` on every machine, the gateway was always
`fdcb:0:0:2::1`, and the yore6 bridge — the thing that maps peer pubkeys to
IPv6 so a guest browser can open a Surf site — treated the local machine as
an anonymous middlebox. Peers had key-derived addresses; *you* didn't.

Eric's question that kicked this off was simple: "instead of every PC booting
with the exact same `fdcb:0:0:2::1` address, could we use the key-derived
address as the pc's address?" The answer turned out to be Yggdrasil's answer:
a node derives **two** things from its key — a /128 identity address for
itself, and a whole routed **/64 prefix** for the devices behind it. That
split became the plan: the host answers at its own yore6 /128, and the guest
LAN becomes a key-derived `fdcb:aIKK:KKKK:KKKK::/64` under a new
`fdcb:a000::/20` block (block-tag nibble, identity nibble, 40 bits of key).
Disjoint prefixes per machine means VM addresses are globally unique — which
is what makes guest-to-guest connections *between* pcs possible at all.

## The review that made the plan honest

The plan went up as a docs PR first, and an automated reviewer promptly found
three real holes. The embarrassing one: I'd written that `matchesLanPrefix`
"verifies" a destination against a key — but two keys sharing the same first
40 bits derive the *identical* /64, so the check can reject impostors yet
can't **select** between honest collisions. The fix reshaped the routing
design: the full DNS-selected key is cached (`prefix → fullkey`) and carried
through routing; a raw `[v6]` literal with multiple roster candidates and no
cache entry fails closed with an RST rather than picking one arbitrarily.

The second hole was a lifecycle landmine: the new `guestConnect` protocol was
to ride the net-fs lobby, and the net-fs lobby *stops when you turn off file
Sharing*. Cross-pc reachability silently dying because someone flipped an
unrelated toggle is exactly the kind of coupling that takes a day to debug
later. The lobby now runs on a reason set — `sharing`, `reach`, `connect` —
and the Sharing switch gates only file access.

Third: `hostConnect`, the seam the inbound path needed, only parsed dotted
quads. An IPv6 destination would have classified as "WAN" and died with "no
internet uplink". Caught at plan time instead of debug time.

## Ten milestones, four waves of agents

Eric then said the thing that set the session's shape: *resolve all open
questions so the entire plan can be built end to end in one go* — and then,
*start implementing now by dispatching agents team*. So the build ran as
waves of parallel background agents on one branch, partitioned by file
ownership, with the orchestrator integrating and committing per wave:

- **Wave 1:** L1 (the frozen `fdcb:a000::/20` derivations + golden vectors),
  L2 (lwIP wasm patch 0008), L5 (the passive guest-address learner).
- **Wave 2:** L3 (identity-derived `"auto"` config), L4 (self-divert).
- **Wave 3:** L6 (VM DNS labels), L7+L8 (cross-pc `guestConnect`).
- **Wave 4:** L9 (Machines/Settings UI + screenshots), L10 (e2e).

Two surprises, one good and one instructive. The good one: the lwIP wasm
rebuild — the RA prefix was *compiled into* `tcpip.wasm` as
`PC_ULA_WORD0..2`, so making it runtime-settable needed a real C patch and a
rebuild, which I'd flagged as the riskiest step in a cloud sandbox. The L2
agent just… did it: clang 18 and wasm-ld were already present, `apt-get
install wasi-libc libclang-rt-18-dev-wasm32` filled the gap, no emscripten
required. The new `pc_set_lan6_prefix` export also carries the deprecation
trick: when the active prefix differs from the legacy one, the initial RA
burst advertises the old `fdcb:0:0:2::/64` with preferred/valid lifetime 0,
so upgraded guests drop their stale SLAAC addresses immediately.

The instructive one: parallel agents share a working tree, and the repo's
generated-index CI gates (`check:help-index`, at the time `check:blog-index`)
diff a regenerated artifact against the committed one. I regenerated the help
index from a tree that contained another agent's *uncommitted* exports —
so the committed index described code that didn't exist yet, and CI went red
on the exact commit that was supposed to fix it. The rule that emerged:
**regenerate an index only in the commit that lands the exports it
describes, never from a mixed tree** — which in practice meant holding
interlocked milestones and committing them as one unit.

## The part the vendored stack refused to do

The inbound half of cross-pc routing needs the host to open a TCP connection
*into* one of its own guests ("peer's guest wants your VM's port 8080; go
knock"). The obvious path — `netStack.tcp.connect` on the vendored lwIP
bundle — turned out to be IPv4-only all the way down: the host parser is a
strict dotted-quad, and `create_tcp_connection` takes a 4-byte address. The
L7/L8 agent verified this rather than assuming (the plan explicitly said
"check, don't assume", a lesson this repo has paid for before), then built
the alternative: `slirp-originate.ts`, a host-originated IPv6 TCP injected
onto the wan0 TUN using the v86-ported slirp's own `TCPConnection` state
machine in the reverse direction, with the pc's identity /128 as the source
so replies route back out the TUN. The vendored stack never learned v6
connect; the slirp did the job from the outside.

## Where it landed

One session, one PR: plan + spec addendum, then L1–L10 across ~40 files and
a rebuilt wasm. A pc now boots, loads its net-fs identity, derives
`fdcb:aIKK:…::/64`, advertises it to guests (evicting the legacy prefix),
answers at its own `fdcb:0:9:1:…` /128 even with zero peers online, learns
its guests' SLAAC addresses passively (privacy extensions make them
unpredictable — you learn, you don't compute), names them
`<vm>.<host>-<key>.yore.internal`, and will splice a TCP stream from a peer's
guest into a local VM — but only if that VM's "Reachable from network"
toggle says so, because the default is off.

Honest caveats: real two-browser P2P can't run in the sandbox (no relays), so
the cross-pc path is proven by an in-process two-sided engine pair and a
simulated e2e; the PR preview deploy is where the live Trystero hop gets
exercised. And the identity underneath is still net-fs's random 128-bit id,
not Ed25519 — the identity-family nibble in the address layout is the
migration lever for when that unification lands.

## Lessons

- **Plan-time review catches design bugs at design prices.** The 40-bit
  collision flaw would have shipped as a subtle misrouting bug; as a review
  comment it cost one paragraph and a cache.
- **A truncated hash can reject; it cannot choose.** If an identifier doesn't
  carry enough bits to be unique, every path that *selects* by it needs the
  full identity from somewhere else — and must fail closed without it.
- **Generated artifacts and parallel writers don't mix.** Regenerate indexes
  in the commit that lands their inputs; a mixed tree makes CI lie in both
  directions.
- **Check what the vendored stack actually supports before designing on it.**
  The v6 `hostConnect` "prerequisite" became a different mechanism entirely
  once someone read the parser.
- **Lifecycle coupling is a security property.** "The transport dies when an
  unrelated toggle flips" is the kind of bug that reads as flaky forever;
  reason-sets beat booleans.

The pc on this desk now has an address that is *its own* — derived from its
key, bookmarkable from a guest, reachable from a friend's machine. The
network finally knows who it's talking to.
