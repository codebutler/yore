# Keyed host address + LAN prefix — every pc gets a unique IPv6 identity

**Status:** planned (address layout shipped; transport superseded)
**Date:** 2026-08-04
**Transport:** The TCP splice and `GC_PING` described here are historical and
must not be extended. Their replacement, including the generic tcpip.js
forwarding table, is the single
[YoreNet IPv6 mesh plan](./2026-08-13-yorenet-ipv6-overlay.md). This document
remains authoritative only for the frozen address layout.
**Supersedes (in part):** the "one shared LAN ULA" assumption in
[Guest networking](../specs/2026-06-21-guest-networking-design.md) and the
"host has no yore6 address of its own" posture of
[Surf over IPv6](../specs/2026-07-24-surf-ipv6-p2p-bridge-design.md).
**Related:** `js/vnet/yore6-addr.ts` (frozen sink layout), `js/vnet/proxy/`
(divert + plugins), `vendor/tcpip/wasm-patches/0006/0007` (dual-stack + RAs),
`js/net-fs/identity.ts` (machine identity), Machines (`js/apps/machines/`).

## Goal

Make the P2P bridge first-class: a pc is not an anonymous router at
`fdcb:0:0:2::1` — it **is** a network node whose addresses derive from its
key, Yggdrasil-style:

1. **Host /128 identity address** — the existing yore6 sink form
   (`fdcb:0:9:1:<key-hint>`), which peers already compute. New: the host
   *answers* at its own address (self-divert), so the same URL works from
   inside a guest, from the host itself, and from any peer's guest.
2. **Host LAN /64 prefix** — key-derived, globally unique per pc. Guests
   (Machines VMs, Linux, …) SLAAC under **this machine's** prefix instead of
   the shared `fdcb:0:0:2::/64`. Every VM address in the world is distinct.
3. **Cross-pc guest reachability** — because prefixes are disjoint, a guest
   on Alice's pc can open a TCP connection to a guest on Bob's pc: the
   gateway diverts the foreign keyed prefix, resolves prefix → peer key,
   and splices the stream over the existing Trystero transport.

## Address plan (new allocations; existing layouts untouched)

Current `fdcb` allocations (frozen — do not change):

| Block | Meaning |
|---|---|
| `fdcb:0:0:2::/64` | legacy shared guest LAN (`::1` gateway, `::2` wan TUN) |
| `fdcb:0000:0009::/48` | yore6 sink: `[6B prefix][u16 identity][8B key hint]` |

New allocation — the **keyed LAN block `fdcb:a000::/20`**:

```
byte:   0    1    2         3..7            8..15
        fd   cb   0xa|ident  key[0..5)      interface id (guest-owned)
                  ────/20──  ──40 key bits─ ─────/64 host bits─────
```

- Byte 2 high nibble `0xa` tags the block (disjoint from all existing
  `fdcb:0xxx` space); low nibble is the identity family code (`0x1` =
  net-fs, matching `IDENTITY_NET_FS_CODE`; nibble-sized here — codes above
  15 need a new block tag, acceptable).
- Bytes 3–7 embed the **first 40 bits of the pubkey**. For key
  `a1b2c3d4…` the prefix reads `fdcb:a1a1:b2c3:d4e5::/64` (block+ident
  byte, then key bytes).
- The embed is a **hint**, like the sink's 64-bit embed but shorter (40
  bits is what fits before the /64 SLAAC boundary). Full-key recovery and
  verification always go through the roster/DNS — never trust the hint
  alone. Note `matchesLanPrefix` **cannot disambiguate** two keys sharing
  the same first 40 bits (both derive the identical /64), so it is a
  *rejection* check, not a selection mechanism. Routing must carry the
  **full DNS-selected key**: when a guest resolves `<host>-<fullkey>` the
  gateway caches `prefix → fullkey` (TTL-bound) and routes on that; a raw
  `[v6]` literal with **multiple** roster candidates for the prefix and no
  cache entry **fails closed** (RST) rather than picking arbitrarily.
  Birthday collision at ~2^20 hosts; with fail-closed routing a collision
  is a connection failure, not a misroute or spoof.

Derived per-host addresses:

| Address | Meaning |
|---|---|
| `<prefix>::1` | this pc's gateway (DHCP/DNS/RA source, host services) |
| `<prefix>::2` | wan0 TUN ULA (replaces `fdcb:0:0:2::2`) |
| `<prefix>::<iid>` | guest/VM addresses (SLAAC or stable) |
| `fdcb:0:9:1:<hint64>` | this pc's public identity /128 (unchanged sink form) |

## What has to change, layer by layer

### `yore6-addr.ts` — new pure functions (L1)

The sink layout is frozen; **add**, never modify:

- `toLanPrefix(identity, pubkeyHex) → { bytes: Uint8Array(8), cidr: string }`
- `hostLanAddress(identity, pubkeyHex) → string` (`<prefix>::1`)
- `isKeyedLanAddress(addr)` / `fromLanAddress(addr) → { identity, keyHint40, iid } | null`
- `matchesLanPrefix(identity, pubkeyHex, addr) → boolean`

Golden vectors in `yore6-addr.test.ts`, frozen forever once guests bookmark
literals (same rule as the sink).

### lwIP wasm — parameterize the prefix (L2)

Patch 0006/0007 compile `fdcb:0:0:2::/64` into the wasm (`PC_ULA_WORD0..2`
drive both the bridge netif's own address and the RA Prefix Info option).
New wasm patch `0008-parameterize-lan6-prefix.patch`:

- `EXPORT("pc_set_lan6_prefix")(w0, w1, w2, w3)` — must be called **before**
  `create_bridge_interface`; RA sender and netif ULA read the stored words
  instead of the compile-time constants. Compile-time default stays the
  legacy prefix (fallback if JS never calls it — old tests keep passing).
- **Legacy-prefix deprecation (decided):** when the active prefix differs
  from the legacy `fdcb:0:0:2::/64`, the RA sender includes a **second
  Prefix Info option for the legacy prefix with preferred/valid lifetime
  0 during the initial RA burst only** — guests that SLAAC'd on the old
  prefix drop it immediately instead of aging it out over hours. Steady-
  state RAs advertise only the keyed prefix.
- `tcpip.mjs` surface: `stack.setLan6Prefix?.(bytes16)`.
- Source-rebuild per `vendor/tcpip/build-wasm.sh` + WASM-PATCH.md entry
  (this wasm is a committed artifact; `bun patch` can't carry it).

### vnet boot — identity-derived config (L3)

- `enable()` awaits `getIdentity()` (net-fs, IndexedDB) before building
  config. New config semantics: `gatewayCidr6: "auto"` (new default) →
  derived from the identity key at enable time; an explicit CIDR remains a
  manual override. Stored configs equal to the old default
  (`fdcb:0:0:2::1/64`) migrate to `"auto"` on read.
- `WAN_ROUTER_IP6` / `WAN_LAN6_PREFIX` become derived values threaded
  through `enableWan` / `enableYore6Sink` config (they already take
  `lan6`/`routerIp6` — only the constants' call sites change).
- Determinism: tests and `?mocknet=1` inject a fixed pubkey (a
  `setTestIdentity` seam on config derivation, not on net-fs), so RA and
  integration tests stay byte-stable.
- `getStatus()` / announce gain `identityAddress` (the /128) and the derived
  `prefix6`; settings-network's TCP/IP panel shows "This PC's address"
  (identity /128 + LAN prefix) with the Automatic/manual choice.

### Self-divert — the host answers at its own address (L4)

Today `tryHandleYore6Tcp` always proxies toward a *remote* peer. New: when
the accepted dest's key hint (or Host-header full key) is **this pc's own
key**, dispatch to the same plugin with `peerKey = me` — net-web's
`resolvePeer` already returns `SELF` for the local key, so the HTTP plugin
serves the local site with no new protocol. Deliverables: a bun test for
the self path, and `http://<name>-<mykey>.yore.internal/` working from a
guest with zero peers online.

### Guest address learning (L5)

The host must know which addresses live behind each tap to answer DNS for
VMs and to terminate inbound cross-pc connects. SLAAC + privacy extensions
(RFC 4941/7217) make guest IIDs unpredictable, so **learn, don't predict**:
a passive learner on the bridge pump (JS already sees every frame) records
per-port `{ mac, ip6[] }` from NDP (NS/NA, DAD) and source addresses.
Surfaced in `getStatus().ports[]` and the Machines per-VM UI. Pure frame
classifier is a bun-tested leaf.

### VM DNS names (L6)

`<vm-label>.<host>-<fullkey>.yore.internal` → AAAA of the learned guest
address (preferring the stable/EUI-64 one when both exist). Machines
assigns `vm-label` from the VM name (sanitized like `formatProxyNodeUrl`);
the proxy DNS resolver (`js/vnet/proxy/dns.ts`) grows a
"labels-left-of-the-key" rule: key still selects the host; extra left
labels select a guest **on** that host. Local resolution answers from the
learning table; remote pcs resolving another host's VM name get the keyed
LAN address formed from `toLanPrefix(key)` + an IID they cannot guess —
so remote VM names resolve via a `resolveName { vmLabel }` **sub-action of
the guest-connect protocol** (L7): the querying gateway forwards to the
key's owner (the name carries the full host key, so it routes exactly like
a connect), answers the guest's DNS query with the returned address at a
short TTL (30s), and NXDOMAINs on timeout/offline. Decided — this ships
with L7, not deferred to the rendezvous swap.

### Cross-pc routing — outbound (L7)

Extend the wan-path divert: dest ∈ `fdcb:a000::/20` and **not** my own
prefix → keyed-LAN divert (sink semantics: never Wisp, never wan0).

- Resolve prefix → peer: prefer the DNS-selected full key from the
  `prefix → fullkey` cache (see Address plan — collision handling); fall
  back to a roster scan computing `toLanPrefix` per known pubkey behind a
  new `resolvePeerByLanPrefix(bytes8)` seam in net-fs, failing closed on
  ambiguity (lobby today; rendezvous later swaps under the seam, same
  rule as `resolvePeer`).
- New net-fs protocol action `guestConnect { destAddr, destPort }` →
  bidirectional byte stream over the existing Trystero data channel
  (reuse the 9P framing transport; this is a new action, not a new room).
- **Lifecycle decoupling:** the net-fs lobby currently stops when the
  Sharing switch turns off (`bootstrap.ts` → `stopLobby()`), which would
  kill prefix resolution and both `guestConnect` halves in a supported
  configuration. L7 separates "presence/transport up" from "file sharing
  enabled": the lobby joins when Sharing is on **or** any VM reachability
  toggle is on (or an outbound keyed-LAN connect needs it); the
  file-sharing switch keeps gating only `nfsReq` file access.
- Verify before splicing: the resolved peer's full key must satisfy
  `matchesLanPrefix` for the dest — mismatch → RST.

### Cross-pc routing — inbound (L8)

Serving side of `guestConnect`: validate dest ∈ my prefix, apply policy,
then `hostConnect(destAddr, destPort)` through lwIP into the guest and
splice. **Prerequisite:** the host-socket seam (`js/vnet/host-socket.ts`)
is IPv4-only today — `classifyDest` / `ipLiteral` only parse dotted quads,
so a keyed IPv6 dest would misclassify as WAN ("no internet uplink" /
wrong egress). L8 explicitly extends `classifyDest` + `hostConnect` to
parse IPv6 literals and classify the derived LAN prefix (and the legacy
ULA) as on-LAN before the splice path relies on it.

**Policy (decided): default OFF, toggle + allowlist.** Per-VM "Reachable
from network" toggle in Machines, with a port-allowlist text field next to
it (comma/space-separated ports; **empty = all ports** while the toggle is
on). Ships in L8, not deferred — a guest VM is not exposed to every peer's
guests by default. The host's own :80/:564 service ports stay governed by
the existing proxy-plugin/manifest table, unchanged.

### Surfacing (L9)

- Machines: per-VM row shows learned IPv6 + a copyable
  `http://<vm>.<host>-<key>.yore.internal/` URL + the reachability toggle.
- TCP/IP panel: identity address, LAN prefix, Automatic/manual, RA status.
- Server/share sheet: "your address" chips use `hostLanAddress` /
  identity /128 alongside the existing DNS-name URL.

## Milestones

- [ ] **L0** This plan + spec addendum merged; decisions frozen.
- [ ] **L1** `yore6-addr` LAN-prefix functions + golden tests (pure, frozen).
- [ ] **L2** wasm patch 0008 (`pc_set_lan6_prefix`) + rebuild + `tcpip.mjs` surface.
- [ ] **L3** Identity-derived vnet config (`"auto"`), migration, mocknet/test
      determinism, status/panel plumbing.
- [ ] **L4** Self-divert: own key → local plugin (`SELF`); guest loads the
      host's own site with zero peers.
- [ ] **L5** Passive guest-address learning table (per-port NDP/source learn).
- [ ] **L6** VM DNS labels left of the key; Machines label assignment.
- [ ] **L7** Keyed-LAN divert + `resolvePeerByLanPrefix` + `guestConnect`
      client half (verify-then-splice).
- [ ] **L8** `guestConnect` serving half + per-VM reachability policy
      (default off).
- [ ] **L9** Machines / Settings / share-sheet surfacing + screenshots.
- [ ] **L10** E2E: guest SLAACs under the keyed prefix and loads
      `http://[identity-v6]/` (single-pc); two-stack simulated cross-pc
      connect test; blog post rides the implementation PR.

Sequencing: L1–L4 are independent of L5–L8 and deliver the "first-class
host" feel on their own; ship them as the first PR. L5–L6 next (local VM
addressing), L7–L8 last (cross-pc), L9–L10 ride along per PR.

## Security considerations

- **Renumbering on key rotation.** The LAN prefix now derives from the
  net-fs key — still a random 128-bit id, not yet Ed25519. Rotation or the
  future identity unification renumbers the LAN. Mitigations: RAs make
  guest renumbering automatic (advertise the old prefix once with
  lifetime 0 on change); the identity-family nibble is the migration
  lever (Ed25519 gets a new code, both resolvable during transition).
  Golden vectors freeze the *derivation*, not the key.
- **Hint truncation.** 40-bit prefix hints are not proof of ownership;
  every cross-pc splice verifies the resolved full key with
  `matchesLanPrefix` before bytes flow.
- **Inbound exposure.** Cross-pc guest reachability is per-VM opt-in,
  default off. The gateway's own plugin ports (:80 …) keep today's
  manifest-driven policy.
- **LAN trust unchanged.** Any local guest still egresses as the host's
  Trystero identity (documented in the yore6 spec); capability tokens
  remain future work.
- **No clearnet leak.** Both keyed blocks (`fdcb:0:9::/48` sink and
  `fdcb:a000::/20` LAN) are divert-or-drop — never forwarded to Wisp.

## Resolved questions

All former open questions are decided; the plan is buildable end to end
with no deferred decisions:

1. **wan TUN ULA display** → **no compat alias.** `wan6` is display-only
   (`getStatus()` → settings panel); it simply shows the derived
   `<prefix>::2`. Nothing parses the old literal.
2. **Remote VM-name resolution** → **ships in L7** as the
   `resolveName { vmLabel }` sub-action of the guest-connect protocol
   (30s-TTL answers, NXDOMAIN on timeout) — not deferred to the
   rendezvous swap. See "VM DNS names".
3. **Legacy `fdcb:0:0:2::/64` deprecation** → **active deprecation** via a
   lifetime-0 Prefix Info option in the initial RA burst (part of wasm
   patch 0008) whenever the active prefix differs from the legacy one.
   See the L2 section. The same mechanism covers future key-rotation
   renumbering.
4. **L8 exposure policy shape** → **toggle + port allowlist** (empty =
   all ports), default off. See "Cross-pc routing — inbound".
