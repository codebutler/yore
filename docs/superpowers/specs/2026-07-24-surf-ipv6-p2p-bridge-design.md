# Surf over IPv6 — bridging key-addressed P2P into the guest stack

**Status:** planned
**Date:** 2026-07-24
**Plan:** [yore6 Guest Proxy — Implementation Plan](../plans/2026-07-24-yore6-proxy-plugins.md)
**Related:** [Guest networking](./2026-06-21-guest-networking-design.md),
vnet dual-stack / RAs (#744), `sdk/system/web/internal/` (Surf), `sdk/system/vnet/internal/wan/` (wan0 Wisp)

> **Addendum (2026-08-04):** the follow-on plan
> [Keyed host address + LAN prefix](../plans/2026-08-04-keyed-host-address-lan-prefix.md)
> makes the bridge first-class: the host answers at its own yore6 /128
> (self-divert), and each pc's guest LAN becomes a key-derived /64 under a
> new `fdcb:a000::/20` block (replacing the shared `fdcb:0:0:2::/64`
> default), enabling per-VM addresses and cross-pc guest reachability. The
> sink layout and decisions below are unchanged; the "host has no address
> of its own" posture is superseded.

## Decisions (locked for the plan)

Copied into the implementation plan — do not re-open without updating both docs:

- Pattern **C** only (gateway proxy); no guest mesh.
- Shared `sdk/system/vnet/internal/proxy/` is dumb; apps supply protocol via manifest `proxy:`.
- First plugin owned by **Server** → `sdk/system/web/internal/proxy.ts` (not Surf).
- One `proxy` object per app through **M7** (not `proxies[]`).
- Addressing **H2** under `fdcb:0000:0009::/48` + human DNS; verify with `matches` on accept.
- Identity **namespaced** now (`net-fs` / `ed25519`); unify is a separate project.
- **DNS labels = `name-<fullkey>`** (32-hex pubkey). The name is **display-only** and
  ignored for resolution; the key alone selects identity / AAAA. Bare
  `alice.yore.internal` does **not** resolve. Forms:
  `http://alice-a1b2…cdef.yore.internal/`, `yore://alice-a1b2…cdef/`,
  plus raw `[v6]` and optional `<fullkey>.pk.yore.internal`.
- **Discovery stays lobby through M7.** Net-web exposes a single
  `resolvePeer(pubkey) → peerId | null` seam (lobby/`findPeerByPubkey` behind
  it today). Gateway/proxy never reads the roster. **Pubkey rendezvous**
  (`joinRoom(f(pubkey))`, Hyperswarm-style) is a later net-web swap under
  that seam — not part of M1–M7.
- Termination = **prefix divert** (sink, never wan0), not per-peer `tcp.listen`.
- HTTP :80 through **M7**; Sharing/Mail/SOCKS/TLS/rendezvous are **M8+**.
- Divert approach: sink dest ∈ yore6 `/48` and terminate TCP in JS by
  reusing/extracting the wan slirp TCP state machine — never wan0, never
  per-peer `tcp.listen`.

## Summary

Surf sites are addressed by **peer pubkey** on a Trystero room (`yore://<pubkey>/…`),
not by IP. Guests on the virtual LAN now speak **IPv6**. This proposal asks: how
do we let a stock IPv6-capable browser *inside* a guest (Linux, Machines, …) open
a Surf site — and, later, other key-addressed pc services — as if they were
ordinary `http://[ipv6]/…` destinations?

The short answer: **don’t run a full crypto-mesh in the guest.** Borrow the
addressing idea from Yggdrasil/cjdns (IPv6 derived from a public key), but
implement reachability as a **gateway-side proxy** on the existing vnet router —
the same pattern Benjojo used to map `.onion` → IPv6 behind a local proxy, and
that Tor2web / I2P HTTP proxies use for browsers that can’t speak the overlay.

The gateway itself is **shared and dumb** (prefix divert, dest→key, port
dispatch). **Protocol behavior is provided by apps** via a new manifest
`proxy:` field (eager ports/DNS + lazy module thunk, same seam as
`scripting:`). Server exports the first plugin (`sdk/system/web/internal/proxy.ts`) so
guest HTTP hits become net-web `webReq`s without vnet importing Surf/Server
UI.

## Motivation

Today the seams are disjoint:

| Layer | Addressing | Transport |
|-------|------------|-----------|
| Surf / net-web | 32-hex pubkey (+ hostname label) | Trystero / WebRTC (`yore-netweb`) |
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
- Works offline among peers already on `yore-netweb` (no clearnet required).

**Non-goals (through M7)**
- Joining the public Yggdrasil/cjdns networks.
- End-to-end overlay encryption beyond what Trystero/net-web already provide
  (we’re not replacing WebRTC crypto with a second mesh cipher).
- Making Surf sites reachable from the *real* Internet without an explicit
  public gateway product.
- Requiring guests to install Tor/I2P/Yggdrasil.
- Perfect 1:1 encoding of full 256-bit keys into 128-bit IPv6 without a side
  channel (see Addressing).

## Proposed architecture: “yore6” gateway

```
 Guest browser                    Host (pc)                         Peer
 ─────────────                    ─────────                         ────
 GET http://[fdcb:…:abcd]/        vnet DNS / RA
      │                           vnet TCP terminate (shared)
      │  TCP SYN to fdcb:9::/64 ──► yore6 proxy service
      │                              │  v6 → {identity, pubkey}
      │                              │  port → manifest plugin
      │                              │  Server.proxy → net-web/proxy.ts
      │                              │       webReq(get, path)
      │                              └──────────────────────────► Trystero
      │◄──── HTTP response ◄──────── rendered HTML ◄─────────────┘
```

### Components

1. **Addressing (`sdk/system/vnet/internal/yore6-addr.ts`)** — pure, bun-tested leaf  
   `pubkey → IPv6` and `IPv6 → pubkey | null` under a dedicated prefix
   (namespaced by identity family — see proxy plugins).

2. **Shared proxy service (`sdk/system/vnet/internal/proxy/`)** — dumb gateway only  
   Prefix divert / TCP terminate for the yore6 ULA; decode dest →
   `{ identity, pubkey }`; look up `(identity, port)` in the **plugin
   table** built from app manifests; hand the accepted stream to that
   plugin. **Does not** import `sdk/system/web/internal/`, `sdk/system/mail/internal/`, `sdk/system/neighbors/internal/`,
   etc. — same seam as “no cross-app imports”: discovery via the
   registry, load via thunk.

3. **Per-app / per-service proxy modules** — declared on manifests  
   Own the real protocol (HTTP↔`webReq`, 9P↔net-fs, …). Eager **data**
   in the manifest (ports, DNS zone, identity family) so Settings / DNS
   can list bindings without loading the app; lazy **module** thunk
   (same shape as `scripting:`) loads handlers on first guest connect.
   See **Proxy plugins via manifests** below.

4. **DNS** — gateway resolver stays authoritative for `*.internal`;
   zones come from plugin declarations (e.g. Server’s `yore.internal`).
   Labels are **`{display}-{fullkey}`**; resolution parses the 32-hex
   suffix and ignores the display prefix (no roster). Bare hostnames do
   not resolve. Optional `<fullkey>.pk.<zone>` is equivalent without a
   display prefix. No A record required through M7 (AAAA-only is fine).

5. **Control panel** — TCP/IP or owning app toggle per binding (default
   on when vnet + the plugin’s backend are up).

### Addressing scheme (concrete sketch)

Use a **pc-local ULA** so we never collide with Yggdrasil/cjdns/ORCHID on a
machine that also runs those:

```
fdcb:0000:0009::/48   # yore6 overlay sink (locked — see Decisions / plan M1)
```

Constraints:

- Surf pubkeys today are **32 hex chars = 128 bits** of random ID (not yet
  Ed25519 — see `sdk/system/neighbors/identity.ts`). Fitting 128 bits of key into an IPv6
  that also carries a prefix leaves **zero** spare bits if we embed the key
  verbatim under a /64.
- Practical options considered (H2+DNS **locked** for M1+):

  | Option | Pros | Cons |
  |--------|------|------|
  | **H1. Truncated hash** (Ygg-like) | Fits /64; stable | Collision risk; need PoW or longer prefix |
  | **H2. /48 with embed** (onion→v6 style) | More key bits | Wider route; still truncated vs 128-bit id |
  | **H3. Full key in DNS only; v6 is opaque handle** | No collision | Guest must use names, not raw key→IP |
  | **H4. Upgrade identity to Ed25519; ORCHID-style hash** | Aligns with Buzz/collab keys | Migration |

**Decision (locked):** ship **H2** under `fdcb:0000:0009::/48` for
`http://[v6]/` plus **DNS names** as the human path. Collision handling: on
accept, verify the peer’s live pubkey hashes to the dest v6; mismatch → RST.
When net-fs identity moves to real asymmetric keys, bump the version nibble /
migrate to an ORCHID-like hash with a registered context id.

Encoding must be **bun-tested** and stable forever once guests bookmark v6
literals.

## Proxy plugins via manifests

The shared service owns **transport + addressing**. Each app (or hoisted
service under an owning app’s manifest) owns **what happens on the wire
after accept**. Pattern matches existing registry seams:

| Existing | Eager (manifest) | Lazy (thunk) |
|----------|------------------|--------------|
| `scripting` + `verbs` | verb schema | `./scripting.ts` handlers |
| `fileActions` | menu labels / matchers | `runFileAction` on the instance |
| **`proxy` (proposed)** | ports, DNS zone, identity | `./proxy.ts` (or `js/<svc>/proxy.ts`) |

### Manifest shape

```ts
// On AppManifest (sketch):
proxy?: {
  /** Which pubkey family dest IPv6 encodes (namespaces yore6-addr). */
  identity: "net-fs" | "ed25519" | string;
  /** Guest-facing TCP ports this plugin claims under the yore6 prefix. */
  listen: { port: number; protocol: string }[];
  /** Optional DNS zone contributed to the gateway resolver. */
  dns?: {
    zone: string; // e.g. "yore.internal"
    // Labels: "{display}-{32hex}" — display ignored; key selects AAAA.
  };
  /**
   * Lazy load — must work WITHOUT launching the app window / create().
   * Same rule as scripting: leaf-safe, no DOM at module load.
   */
  module: () => Promise<ProxyModule>;
};
```

```ts
// What proxy.module() resolves to (sketch):
export interface ProxyConn {
  peerKey: string;       // decoded + verified against dest v6
  port: number;
  protocol: string;      // from listen[]
  // Byte stream already accepted by vnet (read/write/close).
  socket: { read(): …; write(u8): …; close(): void };
}

export interface ProxyModule {
  /** Handle one accepted guest connection (HTTP parse, 9P, …). */
  handleConnection(conn: ProxyConn): Promise<void>;
  /**
   * Optional convenience listing for Settings / share sheets
   * (`{display}-{pubkey}` labels). Not required for DNS resolution —
   * the gateway parses the key from the query name.
   */
  listDnsNames?(): { name: string; pubkey: string }[];
  onDnsNamesChanged?(fn: () => void): () => void;
}
```

Gateway boot / first yore6 packet:

```
for (app of APPS) if (app.proxy) register(app.proxy.listen → app.id)
onAccept(dest, port):
  key = yore6.decode(dest, identity)
  plug = table.get(port)           // conflict = last-wins or lint error
  mod  = await loadProxy(plug.id)  // manifest.proxy.module()
  await mod.handleConnection({ peerKey: key, port, … })
```

Unmapped ports → RST. Two plugins must not claim the same port (registry
lint / typecheck gate, like overlapping `openExts`).

### Example: Server (P2P websites / net-web)

Server is the control panel for the live site; net-web already lives at
`sdk/system/web/internal/` (hoisted — Surf browses, Server inspects, Weave publishes).
The **HTTP guest binding** is declared on Server and implemented next to
net-web so the gateway never `import`s Surf or Server UI.

```ts
// apps/server/manifest.ts
export const manifest = {
  label: "Server",
  kind: "app",
  category: "system",
  icon: "px-server",
  description: "Inspect + control the live web server: KV, files, request log, on/off.",
  // …
  module: () => import("./index.ts"),

  // Guest IPv6 bridge — data eager, handlers lazy.
  proxy: {
    identity: "net-fs",
    listen: [
      { port: 80, protocol: "http" },
    ],
    dns: { zone: "yore.internal" },
    module: () => import("../../net-web/proxy.ts"),
  },
};
```

```ts
// sdk/system/web/internal/proxy.ts — leaf-ish; may import client, not apps/*
import { fetchPage, fetchPost } from "./index.ts";
// fetchPage → resolvePeer(pubkey) inside client (lobby today; rendezvous later)

export async function handleConnection(conn: ProxyConn): Promise<void> {
  const req = await readHttpRequest(conn.socket);
  // conn.peerKey is the full key (from v6 verify / DNS label) — not a roster hint
  if (req.method === "GET" || req.method === "HEAD") {
    const page = await fetchPage(conn.peerKey, req.path, req.query);
    await writeHttpResponse(conn.socket, page);
  } else if (req.method === "POST") {
    const page = await fetchPost(conn.peerKey, req.path, req.body);
    await writeHttpResponse(conn.socket, page);
  } else {
    await writeHttpResponse(conn.socket, { status: 405, … });
  }
}

// Optional: share-sheet / Settings labels only
export function listDnsNames() {
  return getServers()
    .filter((s) => s.hostname && s.pubkey)
    .map((s) => ({
      name: `${s.hostname}-${s.pubkey}`.toLowerCase(),
      pubkey: s.pubkey,
    }));
}
```

Example guest URLs:

```text
http://alice-a1b2c3d4e5f6789012345678abcdef01.yore.internal/blog
http://a1b2c3d4e5f6789012345678abcdef01.pk.yore.internal/blog
http://[fdcb:9:…]/blog
```

HTTP semantics stay in the plugin (not the shared service):

| Guest request | Plugin action |
|---------------|---------------|
| `GET /` / `GET /path` | `webReq` kind `get` |
| `POST /path` + body | `webReq` kind `post` |
| `HEAD` / other | 405 or best-effort GET |
| Peer offline / timeout | 504 Gateway Timeout |
| Unknown v6 / bad hash | shared layer RSTs before `handleConnection` |

Host-rendered Wren stays on the **serving** peer; the plugin only
forwards already-rendered HTML/bytes. TLS out through M7 (LAN trust).

### Example: Sharing (peer net-fs / 9P) — later

Same identity family, different port — guests talk 9P to `[v6]:564`
instead of only the host’s local VFS export.

```ts
// apps/settings-sharing/manifest.ts (sketch)
export const manifest = {
  label: "Sharing",
  kind: "app",
  category: "setting",
  // …
  module: () => import("./index.ts"),

  proxy: {
    identity: "net-fs",
    listen: [{ port: 564, protocol: "9p" }],
    // no dns zone — reuse pubkey / yore.internal AAAA, or add files.internal
    module: () => import("../../net-fs/proxy.ts"),
  },
};
```

### Example: Mail — later (different identity)

```ts
// apps/mail/manifest.ts (sketch addition)
proxy: {
  identity: "ed25519",
  listen: [
    { port: 25, protocol: "smtp" },
    { port: 587, protocol: "smtp" },
  ],
  dns: { zone: "mail.internal" },
  module: () => import("../../mail/proxy.ts"),
},
```

`yore6-addr` must namespace `identity` so a net-fs key and an Ed25519 key
never collide in the same v6 (prefix nibble or separate /48s).

### Why Server, not Surf?

- **Surf** = browser UI (client of net-web).
- **Server** = operator of the live site / natural home for “this machine
  speaks net-web to the network.”
- The guest gateway is acting as a **net-web client toward peers** (same
  path Surf’s `fetchPage` uses); the module lives in `sdk/system/web/internal/`, the
  **declaration** lives on Server so discovery stays manifest-driven and
  UI code stays out of the load path.

Surf does **not** need a `proxy:` entry through M7. (A later Surf-only
binding — e.g. exposing the frontmost tab as a guest preview — would be
a separate plugin.)

### Failure modes

- Bad / truncated key in DNS label → NXDOMAIN (don’t hang the guest).
- Peer unreachable via `resolvePeer` (lobby miss today) → 503/504 from plugin.
- Path traversal / huge bodies → reuse net-web host limits inside the plugin.
- Guest clears AAAA-only DNS → RA + DNS advertise IPv6 resolvers (shared).
- Plugin module throws → shared layer closes the socket; don’t take down vnet.

## Other protocols / services to expose later

Once the shared proxy + first Server/net-web plugin exist, other apps add
their own `proxy:` blocks. Candidates:

| Owning manifest | Module home | Key identity | Guest protocol | Notes |
|-----------------|-------------|--------------|----------------|-------|
| **Server** | `sdk/system/web/internal/proxy.ts` | net-fs | HTTP :80 | M6 |
| **Sharing** | `js/net-fs/proxy.ts` | net-fs | 9P :564 | M8; peer export; host :564 stays local VFS |
| **Mail** | `js/mail/proxy.ts` | ed25519 | SMTP / IMAP-ish | M8; needs identity namespace |

| **Buzz** | `sdk/system/chat-proxy/internal/` | buzz (Nostr secp) | IRC :6667 + OSCAR :5190 | See [Buzz IRC/OSCAR design](./2026-07-26-buzz-irc-oscar-proxy-design.md); gateway-first, classic AIM |
| **Chirp** | under chirp / feed svc | feed keys | ActivityPub / RSS | GET-friendly |
| **Text / Paint / …** | collab gateway | invite + host key | HTTP bounce / WS later | invite URLs stay primary |
| **Wire / Beacon** | under those apps | room keys | HTTP / WS status | ops |
| **Terminal / Linux** | host PTY bridge | host or peer | SSH-like :22 | auth careful |
| **(generic)** | per-app | peer key | TCP port map | onion `HiddenServicePort` analogue |

**Dispatch** is entirely the manifest-derived table — no hard-coded
port→subsystem switch in vnet:

```
(dest_v6, dest_port) → load(app.proxy.module).handleConnection(…)
  Server:     *:80
  Sharing:    *:564
  Mail:       *:25, *:587
  …
```

Peers may later advertise “open ports” in `hello` (onion-descriptor
style); the host still only accepts ports some local manifest claims.

## Alternatives considered

1. **Run Yggdrasil/cjdns.wasm in the guest** — real mesh, huge surface, NAT/WebRTC
   mismatch, doesn’t talk Trystero.
2. **Only special-use DNS + HTTP CONNECT to host** — works for HTTP-aware tools;
   fails for naive `curl http://[v6]` and non-HTTP services. Addressing still
   needed for generic TCP.
3. **SOCKS5 on the gateway** — good for browsers with proxy config; bad UX for
   “it just works” DHCP guests. Could be an **M8 companion** alongside
   transparent proxy.
4. **Public clearnet gateway** (tor2web-style) — separate product; doesn’t help
   closed-loop guests and has serious auth/phishing properties.

## Security considerations

- **LAN trust:** any guest on the vnet can initiate fetches to any reachable
  Surf peer *as the host* (the gateway’s Trystero identity). Document that;
  later: per-guest capability tokens or “guest may only browse” mode.
- **Key confusion:** net-fs pubkey ≠ Buzz Ed25519. yore6 addresses must namespace
  the identity family (bits in the prefix or a version nibble).
- **Collision / spoof:** always check live peer key against v6 hash before
  splicing.
- **SSRFishness:** gateway must not forward yore6 destinations to clearnet Wisp;
  yore6 prefix is **sinkhole + proxy**, never wan0.
- **Content trust:** HTTP from peers is untrusted HTML (same as Surf iframe
  today). Guest browsers get the same XSS surface; no extra privilege.

## Milestones

Authoritative task list + checkboxes:
[yore6 Guest Proxy — Implementation Plan](../plans/2026-07-24-yore6-proxy-plugins.md).

| Milestone | Ships when |
|-----------|------------|
| **M0** Docs locked | Design ↔ plan agree; decisions frozen |
| **M1** Addressing | `yore6-addr` encode/decode/verify + golden tests |
| **M2** Plugin registry | `AppManifest.proxy` + port table + lazy `loadProxy` |
| **M3** Prefix divert | Guest TCP to yore6 dest ↔ host duplex; never wan0 |
| **M4** Dispatch | Accept → decode → plugin `handleConnection` |
| **M5** DNS zones | `name-<fullkey>.<zone>` → AAAA (key parsed; no roster) |
| **M6** Surf HTTP | Server + `net-web/proxy` + `resolvePeer` seam |
| **M7** Guest + Settings | Real guest demo; bindings in TCP/IP settings |
| **M8** Follow-ups | Sharing/9P, Mail, SOCKS, TLS; **pubkey rendezvous** under `resolvePeer` |

## Resolved questions

1. H1/H2 vs H3 → **H2 + DNS** (see Decisions).
2. Unify identities first? → **No**; namespace now; Eric’s unify is separate.
3. Divert vs per-addr listen → **Prefix divert**; terminate via wan/slirp-style
   TCP SM extracted for the yore6 sink (M3).
4. DNS naming → **`name-<fullkey>`**; name display-only; bare hostname does not resolve.
5. Server vs synthetic net-web → **Server** owns the declaration.
6. `proxy` vs `proxies[]` → **One `proxy`** object per app through M7.
7. Decouple lobby now? → **No for M1–M7.** Add `resolvePeer(pubkey)` seam;
   keep lobby behind it; **rendezvous later** (separate / M8+) without redoing yore6.

## References

- Yggdrasil implementation notes: https://yggdrasil-network.github.io/implementation.html
- cjdns: https://github.com/cjdelisle/cjdns
- RFC 7343 ORCHIDv2; RFC 3972 CGA; RFC 7686 `.onion`
- Benjojo, “Giving every Tor Hidden Service an IPv6 address”
- Tor onion service overview; I2P HTTP proxy / SAM
- Veilid networking: https://veilid.com/how-it-works/networking/
- In-tree: `sdk/system/web/protocol.ts`, `sdk/system/vnet.ts`, `sdk/system/vnet/internal/wan/`,
  guest networking design (link above)
