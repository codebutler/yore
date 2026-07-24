# Surf over IPv6 — bridging key-addressed P2P into the guest stack

**Status:** proposal (research + design; not scheduled)
**Date:** 2026-07-24
**Related:** [Guest networking](./2026-06-21-guest-networking-design.md),
vnet dual-stack / RAs (#744), `js/net-web/` (Surf), `js/vnet/wan/` (wan0 Wisp)

## Summary

Surf sites are addressed by **peer pubkey** on a Trystero room (`surf://<pubkey>/…`),
not by IP. Guests on the virtual LAN now speak **IPv6**. This proposal asks: how
do we let a stock IPv6-capable browser *inside* a guest (Linux, Machines, …) open
a Surf site — and, later, other key-addressed pc services — as if they were
ordinary `http://[ipv6]/…` destinations?

The short answer: **don’t run a full crypto-mesh in the guest.** Borrow the
addressing idea from Yggdrasil/cjdns (IPv6 derived from a public key), but
implement reachability as a **gateway-side proxy** on the existing vnet router —
the same pattern Benjojo used to map `.onion` → IPv6 behind a local proxy, and
that Tor2web / I2P HTTP proxies use for browsers that can’t speak the overlay.

## Motivation

Today the seams are disjoint:

| Layer | Addressing | Transport |
|-------|------------|-----------|
| Surf / net-web | 32-hex pubkey (+ hostname label) | Trystero / WebRTC (`cb-netweb`) |
| Guest LAN | `10.0.2.0/24` + ULA `fdcb:0:0:2::/64` | vnet bridge + DHCP/RA |
| Guest internet | Real IPv4/IPv6 | wan0 → Wisp |

A guest can already `curl http://10.0.2.1/`-style host services and (with wan0)
clearnet sites. It **cannot** open Alice’s Surf homepage unless something maps
“Alice’s key” into an IP the guest stack understands and terminates the TCP into
a net-web `webReq`.

That mapping is the product: **key → IPv6 → TCP → Surf page**, transparent to
guest software that only knows BSD sockets and HTTP.

## Prior art (what already exists)

### 1. Full overlay meshes (identity = IPv6)

**cjdns (Hyperboria)** and **Yggdrasil** both treat a node’s public key as the
true identity and **derive an IPv6 address** from a hash of that key. A TUN
device presents the overlay as a normal IPv6 network; applications use stock
sockets. Traffic is end-to-end encrypted to the destination key; intermediate
nodes only forward.

- **cjdns:** IPv6 in `fc00::/8`-style space from the key; DHT routing.
- **Yggdrasil:** IPv6 from truncated SHA-512 of a Curve25519 box key (historically
  `fd00::/8`-shaped; public net has also used `200::/7`). Spanning-tree +
  keyspace routing; DNS explicitly out of scope.

**Takeaway for pc:** the *addressing* model (pubkey → IPv6) is exactly what we
want guests to see. The *routing* model (userspace mesh router + TUN in every
participant) is a poor fit for a browser-hosted wasm gateway and ephemeral
WebRTC peers — we’d be re-implementing Yggdrasil inside lwIP for little gain.

### 2. IETF: ORCHIDv2 and CGA

**ORCHIDv2** ([RFC 7343](https://www.rfc-editor.org/rfc/rfc7343.html)) —
`2001:20::/28` — defines IPv6-shaped **overlay identifiers** that are hashes of
a cryptographic context (used by HIP). They look like addresses at APIs but are
**not** meant to appear in real IPv6 headers on the Internet; an overlay routes
them.

**CGA** ([RFC 3972](https://www.rfc-editor.org/rfc/rfc3972.html)) binds an IPv6
address to a public key for SEND/ND security — related crypto-binding idea, but
aimed at authenticating ND, not peer discovery.

**Takeaway:** ORCHID is the standards vocabulary for “this IPv6 isn’t a locator.”
We can mint addresses in a **ULA we own** (`fdcb:…`) with the same *binding*
property without claiming the IANA ORCHID prefix.

### 3. Name-based overlays + local gateways

**Tor onion services** ([RFC 7686](https://www.rfc-editor.org/rfc/rfc7686.html)
`.onion`): address encodes a key; reachability is rendezvous, not IP. Browsers
use Tor or a **proxy**. **tor2web** and Benjojo’s
[onion→IPv6 /48 mapping](https://blog.benjojo.co.uk/post/tor-onions-to-v6-with-iptables-proxy)
show the pattern we want for *any TCP*:

1. Encode the key material into an IPv6 (or resolve a special-use name → IPv6).
2. Divert packets destined for that prefix to a local proxy.
3. Proxy opens the overlay circuit / fetch and splices bytes.

**I2P** eepsites (`.i2p`) use the same browser-facing idea: HTTP proxy to
`127.0.0.1:4444`, not native IP routing of the destination key.

**IPFS** primarily uses content CIDs + HTTP gateways (`https://ipfs.io/ipfs/…`)
rather than key→IPv6; peer IDs are libp2p multiaddrs. Useful as a reminder that
**gateway HTTP** is often enough for “browser opens P2P content.”

**Veilid** uses 256-bit node IDs and DHT routing with browser WASM over
WebSockets — closer to our Trystero world than to a TUN mesh — but does not
expose a stable IPv6 API for stock guest browsers.

### 4. Pattern taxonomy

| Pattern | Example | Guest sees | Who routes |
|---------|---------|------------|------------|
| A. Full mesh TUN | Yggdrasil, cjdns | Real IPv6 peers | Overlay router in every node |
| B. Crypto ID (ORCHID) | HIP | IPv6-shaped ID | Overlay; not Internet-routable |
| C. DNS + gateway proxy | Tor SOCKS, I2P HTTP, onion→v6 | Name or synthetic IP | Local gateway only |
| D. Clearnet HTTP gateway | tor2web, ipfs.io | `https://gateway/…` | Public operator |

**Recommendation for pc:** **C**, with optional **B-shaped addressing** in a
private ULA — i.e. Yggdrasil’s *names for keys*, Tor’s *termination at a
gateway*. Pattern A is out of scope. Pattern D is a later optional “publish my
Surf site on a public gateway” product, not the guest-LAN story.

## Goals / non-goals

**Goals**
- A guest IPv6 browser can load a peer’s Surf site via `http://[v6]/path` and/or
  a DNS name that resolves to that v6.
- Mapping is **cryptographic**: given pubkey P, anyone can compute the same v6;
  given v6, the gateway can recover enough of P to target net-web (or reject).
- Implementation lives on the **host vnet router** (JS), not in the guest kernel.
- Design extends to **other key-addressed services** (enumerate below), not only
  HTTP/Surf.
- Works offline among peers already on `cb-netweb` (no clearnet required).

**Non-goals (v1 of this feature)**
- Joining the public Yggdrasil/cjdns networks.
- End-to-end overlay encryption beyond what Trystero/net-web already provide
  (we’re not replacing WebRTC crypto with a second mesh cipher).
- Making Surf sites reachable from the *real* Internet without an explicit
  public gateway product.
- Requiring guests to install Tor/I2P/Yggdrasil.
- Perfect 1:1 encoding of full 256-bit keys into 128-bit IPv6 without a side
  channel (see Addressing).

## Proposed architecture: “cb6” gateway

```
 Guest browser                    Host (pc)                         Peer
 ─────────────                    ─────────                         ────
 GET http://[fdcb:…:abcd]/        vnet DNS / RA
      │                           vnet TCP terminate (new)
      │  TCP SYN to fdcb:9::/64 ──► cb6 proxy
      │                              │  v6 → pubkey
      │                              │  net-web webReq(get, path)
      │                              └──────────────────────────► Trystero
      │◄──── HTTP response ◄──────── rendered HTML ◄─────────────┘
```

### Components

1. **Addressing (`js/vnet/cb6-addr.ts`)** — pure, bun-tested leaf  
   `pubkey → IPv6` and `IPv6 → pubkey | null` under a dedicated prefix.

2. **DNS** — extend the gateway resolver (already authoritative for
   `*.internal`)  
   - `alice.surf.internal` → AAAA for Alice’s pubkey (from net-web roster
     hostname map)  
   - Optional: `<pubkey-nibbles>.pk.surf.internal` for key-literal names  
   - No A record required for v1 (AAAA-only is fine on a dual-stack guest).

3. **TCP proxy service on the gateway** — host TCP listener *or* wan0-style
   terminator for prefix `fdcb:9::/64` (name TBD)  
   On accept: parse dest IP → pubkey; parse HTTP; call existing
   `js/net-web/client.ts` fetch; write response. Non-HTTP ports use a
   **protocol table** (below).

4. **Roster glue** — when net-web `hello` updates the Surf roster, refresh
   DNS mappings (hostname → AAAA). Stale peers NXDOMAIN / TCP RST.

5. **Control panel** — optional TCP/IP or Server toggle: “Expose Surf to
   guests over IPv6” (default on when vnet + net-web are up).

### Addressing scheme (concrete sketch)

Use a **pc-local ULA** so we never collide with Yggdrasil/cjdns/ORCHID on a
machine that also runs those:

```
fdcb:0000:0009:<hi>::<lo> /64   # "cb6 / Surf overlay" (example layout)
```

Constraints:

- Surf pubkeys today are **32 hex chars = 128 bits** of random ID (not yet
  Ed25519 — see `js/net-fs/identity.ts`). Fitting 128 bits of key into an IPv6
  that also carries a prefix leaves **zero** spare bits if we embed the key
  verbatim under a /64.
- Practical options (pick in implementation plan):

  | Option | Pros | Cons |
  |--------|------|------|
  | **H1. Truncated hash** (Ygg-like) | Fits /64; stable | Collision risk; need PoW or longer prefix |
  | **H2. /48 with 80-bit embed** (onion→v6 style) | More key bits | Wider route; still truncated vs 128-bit id |
  | **H3. Full key in DNS only; v6 is opaque handle** | No collision | Guest must use names, not raw key→IP |
  | **H4. Upgrade identity to Ed25519; ORCHID-style hash** | Aligns with Buzz/collab keys | Migration |

**Recommendation:** ship **H2 or H1** for `http://[v6]/` plus **DNS names**
(H3) as the human path. Document collision handling: on accept, verify the
peer’s live pubkey hashes to the dest v6; mismatch → RST. When net-fs identity
moves to real asymmetric keys, migrate to an ORCHID-like hash with a registered
context id.

Encoding must be **bun-tested** and stable forever once guests bookmark v6
literals.

### HTTP mapping (Surf v1)

| Guest request | Gateway action |
|---------------|----------------|
| `GET /` / `GET /path` | `webReq` kind `get` |
| `POST /path` + body | `webReq` kind `post` |
| `HEAD` / other | 405 or best-effort GET |
| Peer offline / timeout | 504 Gateway Timeout |
| Unknown v6 / bad hash | TCP RST or 404 |

Host-rendered Wren stays on the **serving** peer (unchanged); the gateway only
forwards already-rendered HTML/bytes.

TLS (`https://`) is **out of v1** — guests trust the LAN gateway the same way
they trust `http://10.0.2.1`. A later option is a gateway-issued cert for
`*.surf.internal` (local CA in the guest image).

### Failure modes

- Peer not in roster → DNS NXDOMAIN / connect fail (don’t hang the guest).
- Trystero offline → same as Surf app today; surface 503 from gateway.
- Path traversal / huge bodies → reuse net-web host limits.
- Guest clears AAAA-only DNS → ensure RA + DNS advertise IPv6 resolvers.

## Other protocols / services to expose later

Once “dest IPv6 in cb6 prefix → pubkey → dispatch” exists, Surf is only the
first **protocol binding**. Candidates already in the desktop:

| Service | Key identity today | Guest-facing protocol ideas | Notes |
|---------|-------------------|-----------------------------|-------|
| **Surf / net-web** | net-fs pubkey | HTTP/1.1 :80 | v1 target |
| **net-fs `/Network`** | same pubkey | **9P** (already on gateway :564 for *local* VFS), WebDAV, or read-only HTTP file tree | Natural dual of Surf; peer share as `\\[v6]\` is hard — prefer 9P/WebDAV |
| **Mail** | Ed25519 identity | SMTP submission / IMAP-ish, or simple HTTP API | Different key namespace than net-fs — needs a **keyring map** or unified identity |
| **Buzz / Buddies IM** | Ed25519 | XMPP subset, IRC, or HTTP long-poll | Presence ≠ site serving |
| **Chirp** | feed keys | ActivityPub-ish HTTP, or RSS over HTTP | Public-read feeds map cleanly to GET |
| **Collab docs** (Text/Paint/…) | invite secret + host pubkey | **Not** raw Yjs over TCP at first — HTTPS page that opens collab, or a small WS gateway | Invite URLs stay primary for humans |
| **Wire / Beacon** | room keys | HTTP status / WebSocket event stream | Ops/debug |
| **Guest services /Ctl** | host-local today | Keep on gateway IP; optionally per-peer control plane later | Don’t conflate with Surf keys |
| **Future: “ports” multi-site** | pubkey + port/site id | Encode site id in IPv6 interface id or URL path `/_site/N/` | Called out in `net-web/config.ts` |
| **Future: SSH-like shell** | host or peer key | SSH to `[v6]:22` → host PTY bridge | High value for Linux guests; careful auth |
| **Future: git / raw TCP** | peer key | TCP splice to a declared peer port | Generic “TCP port map” like onion `HiddenServicePort` |

**Dispatch table (gateway):**

```
(dest_v6, dest_port) → { subsystem, open(stream, peerKey) }
  *:80, *:8080  → net-web HTTP
  *:564         → net-fs 9P (peer export)
  *:25 / *:587  → mail (later)
  …
```

Unmapped ports → RST. Peers advertise optional “open ports” in `hello` later
(analogous to onion service descriptors).

## Alternatives considered

1. **Run Yggdrasil/cjdns.wasm in the guest** — real mesh, huge surface, NAT/WebRTC
   mismatch, doesn’t talk Trystero.
2. **Only special-use DNS + HTTP CONNECT to host** — works for HTTP-aware tools;
   fails for naive `curl http://[v6]` and non-HTTP services. Addressing still
   needed for generic TCP.
3. **SOCKS5 on the gateway** — good for browsers with proxy config; bad UX for
   “it just works” DHCP guests. Could be a **v1.5** alongside transparent proxy.
4. **Public clearnet gateway** (tor2web-style) — separate product; doesn’t help
   closed-loop guests and has serious auth/phishing properties.

## Security considerations

- **LAN trust:** any guest on the vnet can initiate fetches to any reachable
  Surf peer *as the host* (the gateway’s Trystero identity). Document that;
  later: per-guest capability tokens or “guest may only browse” mode.
- **Key confusion:** net-fs pubkey ≠ Buzz Ed25519. cb6 addresses must namespace
  the identity family (bits in the prefix or a version nibble).
- **Collision / spoof:** always check live peer key against v6 hash before
  splicing.
- **SSRFishness:** gateway must not forward cb6 destinations to clearnet Wisp;
  cb6 prefix is **sinkhole + proxy**, never wan0.
- **Content trust:** HTTP from peers is untrusted HTML (same as Surf iframe
  today). Guest browsers get the same XSS surface; no extra privilege.

## Implementation phases (suggested)

| Phase | Deliverable |
|-------|-------------|
| **0. Spec freeze** | This doc + choose H1/H2 addressing; identity versioning |
| **1. Leaf addressing** | `cb6-addr.ts` + tests; pubkey ↔ v6 |
| **2. DNS** | AAAA for `*.surf.internal` from roster |
| **3. HTTP proxy** | Terminate TCP :80 to cb6 prefix → net-web GET/POST |
| **4. Guest demo** | Linux guest `curl` / browser to a peer Surf page |
| **5. Ports table** | 9P or second HTTP service; advertise in hello |
| **6. Polish** | Settings toggle, metrics, https/.internal CA (optional) |

## Open questions

1. Embed key bits in the IID (**H1/H2**) vs DNS-only handles (**H3**) for v1?
2. Unify net-fs and Buzz identities before encoding keys into addresses?
3. Transparent prefix divert (slirp-style) vs explicit `tcp.listen` on each
   mapped address (lwIP may not listen on a /64 easily — likely **prefix divert
   in the wan/forward path**, same family as today’s off-LAN terminator)?
4. Should hostname DNS be global (`alice.surf.internal`) or pairwise
   (`alice.pk.<self>.internal`) to avoid roster collisions?

## References

- Yggdrasil implementation notes: https://yggdrasil-network.github.io/implementation.html
- cjdns: https://github.com/cjdelisle/cjdns
- RFC 7343 ORCHIDv2; RFC 3972 CGA; RFC 7686 `.onion`
- Benjojo, “Giving every Tor Hidden Service an IPv6 address”
- Tor onion service overview; I2P HTTP proxy / SAM
- Veilid networking: https://veilid.com/how-it-works/networking/
- In-tree: `js/net-web/protocol.ts`, `js/vnet/index.ts`, `js/vnet/wan/`,
  guest networking design (link above)
