# YoreNet IPv6 overlay — automatic Tailscale-style mesh

**Status:** planned
**Date:** 2026-08-13
**Supersedes (in part):** the *transport* of [Keyed host address + LAN prefix](./2026-08-04-keyed-host-address-lan-prefix.md) (L7/L8 TCP splice + `GC_PING`). Address layouts in `js/vnet/yore6-addr.ts` stay frozen.
**Related:** `js/vnet/proxy/` (today’s TCP divert), `js/net-fs/guest-connect.ts`, `js/vnet/host-socket.ts`, `js/ping-command.ts`, `js/vnet/wan/slirp.ts`.

## Goal

Every Yore PC is a node on one IPv6 overlay. Coming online on YoreNet is the
only setup. From a Yore Shell on Alice:

```
ping fdcb:0:9:2:…          # Bob’s identity /128
ping bob                   # same, via roster hostname
ping fdcb:a2bb:…::1        # Bob’s LAN gateway — also Bob
```

…and get real ICMPv6 echo replies, over P2P. UDP and TCP to those addresses
work the same way. No per-peer toggle, no “Reachable from network”, no
app-level ping fake.

This is Tailscale’s default mesh: the **node** is always reachable; LAN
subnets behind it (our guests) are a separate, opt-in advertisement.

## What we have vs what that requires

| Piece | Today | Need |
|---|---|---|
| Unique `/64` per PC | yes (`toLanPrefix`) | keep |
| Identity `/128` per PC | yes (`toIpv6`) | keep; this **is** the node address |
| Guest → peer HTTP `:80` | TCP terminate + plugin | keep as a consumer of the overlay |
| Guest → peer guest TCP | `guestConnect` stream splice | replace with packet overlay |
| ICMP / UDP across P2P | no (slirp drops / Wisp-only) | packet overlay |
| `ping` of a peer | `GC_PING` protocol RTT, labeled `p2p` | real ICMPv6 echo over overlay |
| Host sockets → overlay | **reject** (`future work`) | classify + send |
| Transport up | lobby only if sharing / reach / connect | up whenever YoreNet is online |

The L7/L8 splice is the wrong shape. It carries **TCP streams**. ICMP and UDP
are datagrams. A Tailscale node is a **TUN**: IP packets in, IP packets out.
That is the dataplane this plan adds.

## Locked decisions

Do not reopen without updating this doc.

1. **Packet overlay, not per-protocol splice.** Dest ∈ yore6 `/48` or foreign
   keyed LAN `/20` → encapsulate the IPv6 packet and send it to the owning
   peer. Do **not** slirp-terminate those packets. Clearnet (everything else)
   still hits slirp → Wisp.
2. **Identity `/128` is the node address** (Tailscale IP analog). Always
   reachable from any online peer. No toggle.
3. **`<prefix>::1` is the same node**, seen from its LAN. ICMP/TCP/UDP to it
   from a peer land on the host, not on a guest. (Today `serveGuestConnect`
   only splices into guests — that hole is why `::1` looks dead from off-box.)
4. **Guest `/64` inbound stays opt-in** (Machines “Reachable from network”).
   That is subnet routing, not node reachability. Outbound from a guest to
   anyone’s identity `/128` or `<prefix>::1` is always on.
5. **Overlay transport is up whenever YoreNet is `online`.** New lobby reason
   `"overlay"` (or: lobby runs whenever `getState()==="online"`). Sharing
   continues to gate only `nfsReq` file access. First overlay packet must
   not fail with `EOFFLINE` because nobody opened `/Neighbors`.
6. **Anti-spoof on receive.** Drop a packet unless `src` matches the sender’s
   key (`matches` for `/128`, `matchesLanPrefix` for `/20`). Fail closed on
   40-bit prefix ambiguity (same rule as L7).
7. **Never Wisp overlay prefixes.** `fdcb:0000:0009::/48` and `fdcb:a000::/20`
   are divert-or-drop, including ICMP and UDP. (TCP already is.)
8. **`ping` is ICMPv6 echo.** Retire `GC_PING` as the IPv6 path. Self ping is
   a local reply (no P2P). Offline / unknown dest is 100% loss, not a fake
   protocol error dressed as ICMP.
9. **No ACLs in v1.** The roster is the mesh. Being online on YoreNet is
   consent to be pingable / connectable at the node address. Guest VMs are
   the exception (decision 4).
10. **Address layouts stay frozen.** No new block, no moving the gateway IID
    off `::1`.

## Address roles (unchanged bytes)

```
fdcb:0000:0009:0002:<8B key>     identity /128   — the PC (always on)
fdcb:a2KK:KKKK:KKKK::1           host LAN ULA    — the PC, on its /64
fdcb:a2KK:KKKK:KKKK::2           wan0 TUN        — not advertised
fdcb:a2KK:KKKK:KKKK:<guest iid>  guest           — inbound opt-in
```

`ping` of a peer hostname / keyId / identity `/128` / that peer’s
`<prefix>::1` all measure the same node. A guest address under a foreign
`/64` measures that guest, and is refused unless that VM is reachable.

## Dataplane

New module `js/vnet/overlay/` (DOM-free, bun-tested). Live wiring in
`js/net-fs/` next to guest-connect, same room, **new action** so we do not
stuff packets into JSON `nfsGc`.

### Wire

- Trystero action `nfs6` on `yore-netfs` (≤12 byte name).
- Payload: **binary** IPv6 packet (raw IP, no Ethernet). Trystero already
  carries `ArrayBuffer`; do not base64.
- MTU 1280 (IPv6 minimum). Drop larger; do not fragment at the overlay.
  Guests already PMTU toward a default route.
- Optional 1-byte version prefix if we need to rev; start at `0x01`.

One action, one packet, no streams. ICMP echo is two packets. UDP is
packets. TCP (phase B) is packets. Backpressure = Trystero’s.

### Outbound (TUN rx, before slirp)

In `wan.ts` / `sink.ts` pump, **classify the raw IPv6 dest before**
`Slirp.handleFrame`:

```
dest ∈ yore6 /48 or foreign keyed /20
  → overlay.send(pkt, peerKey)
  → do not slirp
dest ∈ own keyed /64
  → should not be on wan0 (lwIP on-link). If it is, drop (today’s
    own-prefix-on-TUN close).
else
  → existing slirp (Wisp / refuse)
```

Resolution: identity `/128` → `fromIpv6` + roster `matches()` (hint is not
proof). Keyed `/20` → prefix cache, then `resolvePeerByLanPrefix` (fail
closed). Unknown / offline → drop. ICMPv6 dest-unreachable is a later
nicety, not v1.

### Inbound (P2P rx)

1. Parse IPv6. Drop truncated / non-v6.
2. Verify src against sender pubkey.
3. Classify dest:
   - **My identity `/128` or my `<prefix>::1`** → local node delivery.
   - **Under my keyed `/64`, not `::1`/`::2`** → inject onto wan0 TUN
     (lwIP routes across the bridge to the guest). Honor reach-policy
     before inject; default off → drop.
   - Else → drop (we are not transit).

Local node delivery (no lwIP IPv6 listen required in v1):

| Proto | Action |
|---|---|
| ICMPv6 echo request | JS builds echo reply, `overlay.send` back |
| ICMPv6 other | drop (NDP never arrives here; overlay dests are off-link) |
| UDP | demux to a host UDP bind table; unbound → drop |
| TCP | phase A: feed the existing plugin/service accept path (identity `:80` etc. already terminate in JS). phase B: inject onto a netif that owns the `/128` so lwIP can listen. |

Replies the host generates (echo reply, UDP, TCP) go `overlay.send` to the
src’s owner — they must **not** be written to wan0 or lwIP will hairpin
them into a loop.

### Host-originated (Yore Shell, Wine, Executor)

`classifyDest` today **rejects** overlay dests. Change:

```
kind: "overlay", ip: "<compressed v6>"
```

- **ICMP / `pingEcho`:** do not use `stack.ping` (IPv4-only, same class of
  gap as `stack.tcp.connect`). Craft ICMPv6 echo in JS, send on overlay,
  match echo reply by id/seq. Self dest → local reply.
- **UDP:** `hostUdpConnect` for overlay dests writes datagrams onto
  overlay, reads replies. (v4 overlay is out of scope.)
- **TCP:** phase A can keep slirp-originate *without* TUN inject: slirp
  emits IP, overlay carries it, replies enter slirp. Phase B is the same
  path guests use (packets on overlay, peer’s stack owns TCP).

Wine/Executor/curl to `[bob-identity]:80` is in scope. That is the
“no setup” half of host sockets.

### Guests

No guest change. They SLAAC, install a default route via RA, send off-LAN
IPv6 to the gateway. lwIP forwards it out wan0. Overlay intercepts. From
the guest’s point of view this is just IPv6.

A guest pinging Bob: `ping fdcb:0:9:2:…` is real ICMPv6. Today that SYN
path does not exist for ICMP (slirp only NDP-answers). After: packet
leaves wan0, overlay delivers, Bob’s JS replies, packet comes back TUN →
guest. That is the e2e proof.

## `ping` command

`js/ping-command.ts` today branches IPv4 → `vnet.pingEcho`, overlay names
and v6 → `GC_PING`. After:

- Resolve target to an IPv6 dest (identity `/128` for keyId/hostname;
  literal otherwise).
- If dest is overlay (yore6 / keyed-LAN of a peer, or our own node
  addresses) → `overlay.pingEcho(dest)` (real ICMP).
- If dest is on-LAN IPv4 / our own guest → existing `vnet.pingEcho` /
  honest error.
- Output looks like IPv4 ping (bytes, icmp_seq, time ms). Drop the `p2p`
  label — the transport is an implementation detail, like Tailscale’s
  WireGuard.

## Transport lifetime

`js/net-fs/bootstrap.ts`: add reason `"overlay"` set whenever
`networkState === "online"`. Overlay send on a missing lobby calls
`ensureGuestConnectTransport()` *and* that reason is already true, so the
first ping does not have to fail to teach the lobby to start.

Roster is the peer set. Offline Bob → 100% loss, not a hang.

## What we explicitly do not do in v1

- IPv4 overlay (no `100.x` analog). IPv6 only.
- lwIP IPv6 `tcp.connect` / `ping` / `listen` wasm work. Host v6 client is
  JS; node delivery for TCP phase A reuses JS terminate. A later wasm
  patch can install the `/128` on a netif and retire that.
- ICMPv6 errors (dest unreachable, PTB) as a required feature.
- Transit (Alice sending us packets for Carol).
- Clearnet IPv6 via overlay.
- Changing `::1` as the LAN host id.

## Milestones

- [ ] **O0** This plan merged. Decisions frozen.
- [ ] **O1** Pure overlay leaf: classify dest, resolve peer, anti-spoof,
      ICMPv6 echo request/reply codec. Golden tests. No I/O.
- [ ] **O2** `nfs6` action + engine (send/recv packets, pingEcho helper).
      Two engines glued in-process (same shape as `guest-connect.test.ts`).
      Lobby reason `"overlay"` when online.
- [ ] **O3** TUN intercept: wan0/sink classify overlay dests **before**
      slirp; inbound inject to TUN for guests / local node delivery for
      identity + `::1`. Debug flag `yore.vnet.overlayDebug=1`.
- [ ] **O4** Host `ping` uses overlay ICMPv6. Shell: `ping <peer>` /
      `ping <identity-v6>` / `ping <peer-prefix>::1` prints real RTT.
      Self ping works offline. E2E: two Playwright contexts, glued
      transport (sandbox has no relays) — same harness as
      `keyed-lan-cross-pc.mjs`.
- [ ] **O5** UDP over overlay. Guest UDP to peer identity; host
      `hostUdpConnect` overlay dests. Tiny echo fixture in e2e.
- [ ] **O6** Host TCP overlay (Wine/curl/shell). `classifyDest` overlay
      kind; slirp-originate without TUN loop. Guest TCP to identity `:80`
      keeps working (phase A terminate).
- [ ] **O7** Guest `/64` inbound over packets (reach-policy still default
      off). Retire `guestConnect` TCP splice + `GC_PING` once O4–O7 are
      green. Keep `resolveName`.
- [ ] **O8** Surfacing: TCP/IP status / `ifconfig yore0` already lists the
      addresses; ping manpage/help; DIVERT.md rewritten for packets.
      Blog post rides the implementation PR, not this one.

Sequencing: O1–O4 is the ping demo (the acceptance test for “automatic
Tailscale”). O5–O6 are “the works” for the node. O7 deletes the old
splice. Do not start O7 until `ping` is real — otherwise we will keep
`GC_PING` “for now” forever.

## Security

- **Node exposure.** Online on YoreNet ⇒ pingable and connectable at the
  identity `/128` and `<prefix>::1`. That is the product. Do not add a
  “stealth” toggle in v1.
- **Guest exposure.** Unchanged: default off, per-VM toggle + port
  allowlist.
- **Spoofing.** 40-bit / 64-bit embeds are hints. Receive path verifies
  the full roster key. Ambiguity fails closed.
- **Clearnet leak.** Overlay prefixes never enter Wisp, including ICMP/UDP
  (today only TCP is diverted; that is a leak waiting to happen).
- **Loop.** Host-generated overlay replies must not be written to wan0.

## Resolved questions

1. **Packet overlay vs extend splice to UDP/ICMP?** Packet overlay.
   Splice cannot carry ICMP without remaining a fake. UDP splice would be
   a second conntrack beside Wisp’s. One TUN-shaped dataplane covers all
   three.
2. **Is `<prefix>::1` the node or a guest gateway only?** The node. Peers
   pinging it must hit the host. Guests on that `/64` still use it as
   their on-LAN router (unchanged).
3. **Are VMs automatic too?** No. Node = automatic. VM = subnet route,
   opt-in. Revisit if “every guest is a peer” becomes the product.
4. **lwIP IPv6 client in wasm first?** No. That is a real patch (parser +
   `create_tcp_connection` is 4-byte today) and it blocks ping. JS ICMP
   and JS host client unblock O4–O6. Wasm dual-stack listen is a follow-on
   that retires JS terminate for node TCP.
5. **New Trystero room?** No. Same `yore-netfs` room, new action `nfs6`.
   Roster/hello already live there. A second room would split presence.
6. **Binary vs JSON packets?** Binary. ICMP echo is ~64 bytes; JSON+base64
   on every packet is how we got `GC_CHUNK` for TCP streams.

## Acceptance (O4)

Two online Yore PCs, no extra settings, Yore Shell on Alice:

```
$ ping bob
PING fdcb:0:9:2:… 64 bytes
64 bytes from fdcb:0:9:2:…: icmp_seq=0 time=12 ms
```

Same for Bob’s identity literal and Bob’s `<prefix>::1`. Offline Bob is
timeouts, not `EOFFLINE` because the lobby was down. Guest on Alice
`ping`s the same address and also gets echo replies.
