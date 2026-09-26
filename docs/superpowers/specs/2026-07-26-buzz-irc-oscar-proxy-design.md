# Buzz over IRC + OSCAR — guest chat bridge

**Status:** planned  
**Date:** 2026-07-26  
**Plan:** [Buzz IRC/OSCAR Proxy — Implementation Plan](../plans/2026-07-26-buzz-irc-oscar-proxy.md)  
**Related:** [Surf / yore6 guest proxy](./2026-07-24-surf-ipv6-p2p-bridge-design.md),
[yore6 plan](../plans/2026-07-24-yore6-proxy-plugins.md), `sdk/net/chat/internal/`, `sdk/system/vnet/internal/proxy/`

## Goal

Let stock chat clients inside TCP/IP guests reach the Buzz P2P mesh the same
way stock browsers reach Surf — through the **yore6 / gateway proxy** seam — so
a Windows XP or Mac OS 8-era **classic AIM** binary (and a stock IRC client)
can IM Buzz peers and join Buzz rooms without speaking Trystero.

## Decisions (locked)

- **Pattern C only** — reuse the dumb `sdk/system/vnet/internal/proxy/` gateway; Buzz supplies
  protocol via manifest `proxy:`. No guest-side mesh.
- **Gateway-first** — primary accept path is the LAN gateway
  (`10.0.2.1` / ULA) on `:6667` (IRC) and `:5190` (+ Oscar companion ports).
  Peer-keyed yore6 / `*.buzz.internal` URLs are optional later; chat is
  session-shaped, not site-shaped.
- **Service decoupled from the Buzz app** — a headless `js/buzz/service`
  joins the lobby and owns presence/IM/rooms. The Buzz windowed app is
  optional chrome over that service. The proxy must work with the app
  never opened.
- **Two guest protocols:** IRC + **OSCAR** (not TOC2).
- **OSCAR target clients:** classic AIM from the **Windows XP / Mac OS 8–9
  era** (AIM 4.x–5.x). TOC2 is out of v1 — those clients are not the goal.
- **Channels in v1** — IRC `JOIN` and OSCAR chat rooms both map to Buzz rooms.
- **Per-connection guest identity** — each IRC/OSCAR TCP session mints an
  ephemeral Buzz/Nostr keypair on the fly (screen name from NICK / AIM
  login). Guests appear as distinct roster entries, not as the host.
- **Lobby discovery through v1** — `findPeerByPubkey` / roster; no pubkey
  rendezvous in this plan.
- **Identity family `"buzz"`** in `yore6-addr` (code `0x0002`) for any future
  peer-keyed AAAA; DNS must accept **64-hex** Nostr keys (split labels).

## Motivation

Surf’s proxy already proves: guest TCP → host terminate → Trystero plugin.
Buzz is the natural second plugin, but the product shape differs:

| | Surf HTTP | Buzz chat |
|--|-----------|-----------|
| Guest verb | `GET` a peer site | Sign on, then talk to many peers |
| Connection | Short request/response | Long-lived session |
| Addressing | Dest key = peer | Gateway server; nicks/buddies = roster |
| Failure | 503/504 page | Disconnect / offline buddy |

Without this bridge, a guest AIM or IRC client can only reach clearnet (via
wan0/Wisp) or nothing — never the live Buzz roster sitting one hop away on
the host.

## Target clients

### OSCAR / AIM (primary product beat)

| Era | Client | Notes |
|-----|--------|-------|
| Win XP | **AIM 5.0 – 5.1.x** (e.g. 5.1.3036) | Classic UI; Setup → Connection can set Host/Port to gateway `:5190` |
| Mac OS 8/9 | **AIM 4.x** (Mac) | Often **cannot** set a custom server → needs DNS hijack of `login.oscar.aol.com` / `oscar.aol.com` → gateway IP |
| Stretch | AIM 5.9 / early 6.x | Only if the SNAC subset happens to satisfy them; not a v1 gate |

**Not v1 targets:** modern Pidgin (Oscar removed), TOC-only toys (TiK / vAIM),
ICQ-primary clients (can share some SNACs later).

### IRC (companion)

Any stock IRC client in the guest (irssi, mIRC, HexChat, Colloquy-era, …)
against `10.0.2.1:6667` / `irc.buzz.internal`.

## Why OSCAR, not TOC2

| | TOC2 | OSCAR |
|--|------|-------|
| Classic AIM.exe (XP / Mac 8) | No | **Yes** |
| Impl cost for IM+rooms | Lower | Higher |
| Chat rooms | First-class ASCII | Chat foodgroup (heavier, proven by RetroAIM-class servers) |
| Matches stated goal | Miss | Hit |

TOC2 remains a possible later twin over the same session core; it does not
unlock the clients we care about.

## Architecture

```
Guest AIM 5.x / Mac AIM 4.x / irssi
        │  TCP to gateway (and DNS spoof for oscar.aol.com*)
        ▼
sdk/system/vnet/internal/proxy/          dumb divert + port→plugin
        │
        ▼
apps/buzz/manifest.ts  proxy: { identity:"buzz", listen:[6667,5190,…], dns }
        │
        ▼
sdk/system/chat-proxy/internal/index.ts    demux by port/protocol
   ├─ irc/                IRC server facade
   └─ oscar/              FLAP + SNAC subset (auth, BOS, IM, buddies, chat)
        │
        ▼
sdk/system/chat-proxy.ts        ensureBuzzService() — headless lobby + presence
        │
        ▼
sdk/net/chat/internal/{net,presence,protocol}.ts → Trystero yore-buzz-*
```

### Manifest sketch

```ts
// apps/buzz/manifest.ts
proxy: {
  identity: "buzz",
  listen: [
    { port: 6667, protocol: "irc" },
    { port: 5190, protocol: "oscar" },
    // Companion Oscar service ports as needed for AIM 4/5 redirects
    // (BOS/chat/etc. — exact set locked in the plan when the auth→BOS
    //  redirect table is chosen). Same plugin module handles all.
  ],
  dns: { zone: "buzz.internal" },
  module: () => import("../../buzz/proxy/index.ts"),
},
```

Declaration on Buzz; implementation under `sdk/net/chat/internal/` so the module loads
without `create()` / DOM (same rule as Server → `sdk/system/web/internal/proxy.ts`).

### Headless service

Today lobby join is tied to Buzz sign-on UI. Extract:

- `ensureBuzzService()` — `ensureOnline` + `joinLobby` + presence start;
  refcounted; safe to call from proxy and from the app.
- `releaseBuzzService()` — drop a ref; tear down only when refs hit zero
  **and** the app is not signed on.
- App sign-on becomes “take a service ref + show UI”, not “own the lobby.”

No cross-app imports; proxy and app both import `js/buzz/*` only.

## Guest addressing & DNS

### Primary (v1)

| Name | Resolves to | Use |
|------|-------------|-----|
| `irc.buzz.internal` | gateway A/AAAA | IRC clients |
| `aim.buzz.internal` | gateway A/AAAA | AIM when Host is configurable |
| `buzz.internal` apex | gateway | directory / human hint in Settings |
| `10.0.2.1` / ULA gateway | — | literal Host/Port |

### Classic AIM hostname hijack (required for Mac AIM 4.x)

Many era clients hardcode AOL names. The guest DNS server (already on the
gateway) must answer locally:

| Query | Answer |
|-------|--------|
| `login.oscar.aol.com` | gateway A (+ AAAA if useful) |
| `oscar.aol.com` | gateway |
| related Oscar hostnames as discovered during client bring-up | gateway |

These answers are **vnet-local only** (never forwarded to wan0). Document in
Settings: “Classic AIM: point Host at the gateway, or rely on built-in
`login.oscar.aol.com` hijack.”

### Future peer-keyed DNS (not v1-critical)

64-hex Nostr pubkeys do not fit one 63-octet DNS label. When peer URLs land:

- `alice-<32hex>.<32hex>.buzz.internal`
- `<32hex>.<32hex>.pk.buzz.internal`

`yore6-addr` gains `IDENTITY_BUZZ` / `0x0002`; embed still truncated + `matches()`.

## OSCAR surface (v1)

Implement a **server-side subset** sufficient for AIM 4.x–5.x sign-on against
our gateway — guided by what RetroAIM-class servers expose, but only what
Buzz can back:

| Oscar concern | Buzz mapping | v1? |
|---------------|--------------|-----|
| FLAP connect + auth / sign-on | Local session; screen name cosmetic; password ignored or any | ✅ |
| BOS redirect to gateway service port(s) | Same host, companion listen ports | ✅ |
| Buddy list + presence | Live Buzz roster (+ saved buddies if useful) | ✅ |
| ICBM IM + typing | `sendIm` / `recvIm` + typing action | ✅ |
| Away / location | `setStatus` / away message | ✅ |
| Chat rooms (channels) | Buzz `joinChatRoom` / room `chat` | ✅ |
| Warn / evil | Buzz warn meter | optional |
| Buddy icons / file transfer / directory | — | ❌ v1 |
| ICQ-specific | — | ❌ |
| TOC1/TOC2 | — | ❌ v1 |

**Multi-port reality:** classic Oscar clients authenticate then open additional
TCP connections to BOS / chat / etc. v1 must either (a) advertise only
gateway ports we listen on, or (b) multiplex services on `:5190` if the
client tolerates it. Prefer **explicit companion ports on the gateway**
matching what AIM 5.1 expects, with DNS/hosts already pointing at us.
Exact port table is an implementation lock in B3 after the first AIM 5.1
capture against a stub authenticator.

## IRC surface (v1)

| Guest | Buzz |
|-------|------|
| NICK / USER / PONG | Local session |
| PRIVMSG nick | `sendIm` |
| PRIVMSG #slug | room `chat` |
| JOIN / PART #slug | join/leave room |
| LIST / NAMES / TOPIC | rooms + meta |
| AWAY | `setStatus` |
| CTCP ACTION | `body.action` |
| WHOIS | presence + pubkey |

Nick uniqueness: prefer `screenName` when unique; else `name#abcd` (pubkey
suffix). Collisions never silently merge two peers.

## Security

- **LAN trust:** any guest on the gateway can mint a Buzz identity and
  speak on the mesh (no password). Distinct from the host’s own identity;
  no per-guest capability tokens in v1.
- **Password:** Oscar/IRC passwords are not host login secrets — accept any /
  ignore; do not store.
- **No clearnet Oscar/IRC uplink** — these ports are sink+plugin only; never
  forward guest `:5190` to wan0 as a side effect of DNS hijack mistakes.
- **yore6 never wan0** — unchanged from Surf design.

## Alternatives considered

1. **TOC2 only** — cheaper; fails the XP / Mac OS 8 AIM.exe goal.
2. **XMPP** — modern, but not the classic AIM binary story.
3. **Buzz app must be open** — couples guest networking to UI; rejected.
4. **Peer-AAAA as primary** — wrong shape for multi-buddy sessions.
5. **Vendor RetroAIM / run a Go server** — wrong runtime (we need in-browser
   JS on the host gateway, signed into Trystero). Reuse *protocol knowledge*,
   not the binary.

## Milestones

Authoritative checkboxes:
[Buzz IRC/OSCAR Proxy — Implementation Plan](../plans/2026-07-26-buzz-irc-oscar-proxy.md).

| Milestone | Ships when |
|-----------|------------|
| **B0** | This design + plan agree; decisions frozen |
| **B1** | `buzz` identity + 64-hex DNS helpers (tests); Oscar hostname hijack hooks designed |
| **B2** | Headless `ensureBuzzService()` |
| **B3** | Buzz `proxy:` + gateway listens; Settings row |
| **B4** | IRC MVP (IM + channels) |
| **B5** | OSCAR auth + BOS + buddy list + IM (AIM 5.1 against gateway) |
| **B6** | OSCAR chat rooms + IRC polish; Mac AIM 4 DNS path |
| **B7** | Guest demo notes, Settings copy URLs, blog post |

## Out of scope (v1)

- Clearnet public AIM/IRC gateway
- TOC1/TOC2
- Persisted / password-gated guest identities (ephemeral per TCP session only)
- Pubkey rendezvous
- Chirp/Nostr DMs as a fallback for offline peers
- Full Oscar parity (icons, FT, ads, ICQ)
- Unifying net-fs and Buzz key types
