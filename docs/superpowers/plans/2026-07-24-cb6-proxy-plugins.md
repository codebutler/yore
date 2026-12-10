# yore6 Guest Proxy — Implementation Plan

**Issue:** #2697

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a stock IPv6 guest (Linux, Machines, …) open key-addressed P2P services — starting with peer Surf sites — as ordinary `http://[v6]/…` / `http://alice-<fullkey>.yore.internal/…` destinations, via a **shared dumb gateway proxy** on vnet whose **protocol behavior is provided by apps** through a new manifest `proxy:` field.

**Architecture:** Guests already have dual-stack LAN (`10.0.2.0/24` + ULA `fdcb:0:0:2::/64`) and optional wan0 clearnet. We add a **yore6 sink prefix** (separate from the LAN ULA). Traffic to that prefix is **diverted and TCP-terminated on the host** (same family as wan0’s off-LAN terminator — never forwarded to Wisp). Dest IPv6 decodes to `{ identity, pubkey }`; dest port selects a **plugin** registered from `AppManifest.proxy`. The first plugin is **Server → `js/net-web/proxy.ts`** (HTTP ↔ net-web `webReq`). Companion story: `blog/2026-07-24-cb6-guest-p2p-proxy.md`.

```
guest ─TCP SYN─► lwIP ─(dest ∈ yore6 prefix)─► divert / terminate
                                              │  decode v6 → {identity, pubkey}
                                              │  port → APPS[id].proxy
                                              ▼
                                    load(proxy.module) → handleConnection
                                              │  (Server) net-web fetchPage/Post
                                              ▼
                                         Trystero peer ──► rendered HTML
```

**Tech Stack:** vanilla ES-module / TypeScript pc app (no build step); existing `js/vnet/` (tcpip.js lwIP, DNS, `services.ts` host listeners, wan0 divert pattern); existing `js/net-web/` client + lobby; app registry manifests. `bun test` for addressing + HTTP framing + registry; Playwright for Settings; PR-preview / real guest for e2e (sandbox cannot prove Trystero + guest together).

## Milestone map

| Milestone | Ships when… | Depends on |
|-----------|-------------|------------|
| **M0** Docs locked | Design + this plan agree on decisions; no runtime code | — |
| **M1** Addressing | `yore6-addr` encode/decode/verify + golden tests | M0 |
| **M2** Plugin registry | `AppManifest.proxy` typed; port→plugin table; lazy `loadProxy` | M0 |
| **M3** Prefix divert | Guest TCP to a yore6 dest completes handshake + byte duplex; never hits wan0 | M1 |
| **M4** Dispatch | Accepted yore6 conns routed to a loaded plugin `handleConnection` | M2, M3 |
| **M5** DNS zones | `name-<fullkey>.<zone>` → AAAA (parse key; no roster) | M1, M2 |
| **M6** Surf HTTP | Server manifest + `net-web/proxy` + `resolvePeer` seam | M4, M5 |
| **M7** Guest + Settings | Real guest curl/browser demo; bindings visible in TCP/IP settings | M6 |
| **M8** Follow-ups | Sharing/9P, Mail, …; **pubkey rendezvous** under `resolvePeer` | M7 |

Each milestone is a complete, reviewable increment with its own tests and commit(s). Do not start a milestone until its dependencies’ acceptance criteria are green.

## Decisions locked (do not re-open)

- **Pattern C only** — gateway proxy + synthetic IPv6 / DNS. No Yggdrasil/cjdns mesh in the guest. No clearnet public gateway in M0–M7.
- **Shared service is dumb** — `js/vnet/proxy/` owns prefix divert, TCP terminate, dest→key, port→plugin dispatch, DNS zone hooks. It **must not** import `js/net-web/`, `js/mail/`, `js/net-fs/`, or any `js/apps/*`.
- **Plugins via manifests** — eager `proxy: { identity, listen, dns?, module }` on `AppManifest`; lazy `module()` thunk (same seam as `scripting:`). Handlers must load **without** `create()` / opening a window; no DOM at module load.
- **First plugin owner = Server** (not Surf, not a synthetic `net-web` registry row). Implementation lives at `js/net-web/proxy.ts`; declaration on `js/apps/server/manifest.ts`.
- **One `proxy` object per app through M7** — not `proxies[]`.
- **Addressing = H2 + DNS** — embed truncated key material under **`fdcb:0000:0009::/48`**; **plus** DNS labels **`{display}-{fullkey}`** → AAAA. On accept, **verify** pubkey against dest v6; mismatch → RST.
- **Identity namespacing now; unify later** — `yore6-addr` takes an `identity` family (`"net-fs" | "ed25519" | …`). Eric’s identity merge is a separate change.
- **DNS = name + full key; name ignored** — canonical guest name is
  `alice-a1b2c3d4e5f6789012345678abcdef01.yore.internal`. Resolver extracts the
  trailing 32-hex pubkey and ignores the display prefix. Bare `alice.yore.internal`
  does **not** resolve. Optional `<fullkey>.pk.yore.internal` and raw `[v6]` also work.
  DNS does **not** consult the lobby roster.
- **Discovery = lobby through M7, rendezvous later** — introduce
  `resolvePeer(pubkey) → peerId | null` in net-web (wraps today’s
  `findPeerByPubkey`). Proxy/fetch go through that seam only. **Do not** build
  room-per-key rendezvous in M1–M7; swap it under `resolvePeer` in a later PR
  when lobby should become optional.
- **Termination = prefix divert** — intercept dest ∈ yore6 `/48` on the host stack path (same conceptual family as wan0’s off-LAN terminator). Reuse or extract TCP termination from `js/vnet/wan/slirp.ts` for the sink; do **not** `tcp.listen` per peer address; do **not** forward yore6 to Wisp.
- **Default on** when vnet is enabled (cold `resolvePeer` miss → 503/504, not a hard gate to register the binding).
- **HTTP only through M7** — port 80 via Server plugin. Sharing/9P, Mail, SOCKS, TLS, rendezvous land in **M8+**.
- **TLS out through M7** — guests trust the LAN gateway like `http://10.0.2.1`.

## Global Constraints

- **No cross-app imports.** Gateway discovers plugins via `APPS` / manifest thunks only. Net-web proxy may import `js/net-web/*` and shared leaves; it must not import `js/apps/server` or `js/apps/surf`.
- **All new shared code is TypeScript** under `js/vnet/proxy/`, `js/vnet/yore6-addr.ts`, and `js/net-web/proxy.ts` (+ HTTP helpers). Strict-checked by root `tsconfig.json`. Pure modules importable headless under `bun test`.
- **yore6 must never egress wan0.** Destinations in the yore6 prefix are sinkholed; forwarding them to Wisp is an SSRF-class bug. Tests must assert this (M3).
- **Guest LAN ULA stays `fdcb:0:0:2::/64`.** yore6 uses a different prefix under `fdcb::/16`.
- **Existing host services** (`services.ts` :564 9P local VFS, :1024 /Ctl) stay on the **gateway IP**. Peer 9P-over-yore6 (M8) must not steal local :564 semantics.
- **UI primitives only** in Settings — toolkit / tokens / VT323 / shadow isolation (`.claude/rules/gui-apps.md`).
- **Stage by explicit path**; never `git add -A`/`-a`. Conventional commits (`feat(vnet):`, `feat(net-web):`, `feat(server):`). Commit per milestone task.
- **Network IDs use `"cb"`**, not `"codebutler"`.
- **Four CI gates** before push: `bun run lint && bun run format:check && bun run typecheck && bun test`.

## Addressing constants (verbatim — lock in `yore6-addr.ts`)

```
# Guest LAN (existing — do not change)
fdcb:0000:0002::/64     bridge / SLAAC

# yore6 overlay sink (new)
fdcb:0000:0009::/48     yore6 prefix (divert + terminate here)
```

Bit layout is documented in the `yore6-addr.ts` file header and frozen by golden tests:

- 48-bit prefix `fdcb:0000:0009`
- 16-bit identity + version field (`"net-fs"` → `0x0001`)
- remaining bits = truncated key material (H2)

API:

- `toIpv6(identity, pubkeyHex) → string`
- `fromIpv6(addr) → { identity, pubkeyHint } | null`
- `matches(identity, pubkeyHex, addr) → boolean`
- `isYore6Address(addr) → boolean`

Pubkeys today are 32-hex (128-bit). Embedding is **truncated**; collisions are handled by `matches` + RST.

## Reference patterns (read before starting)

- **Design:** `docs/superpowers/specs/2026-07-24-surf-ipv6-p2p-bridge-design.md`
- **Manifest + scripting thunk:** `js/apps/calc/manifest.ts` + `js/wren/app-dispatch.ts` `loadScripting`
- **Host TCP listeners (gateway IP only):** `js/vnet/services.ts`
- **Off-LAN terminate (reuse for yore6 sink):** `js/vnet/wan/{wan,slirp}.ts`
- **DNS request handler:** `js/vnet/index.ts` `buildDnsRequestHandler`
- **Net-web client:** `js/net-web/{index,client,lobby,protocol}.ts`
- **Server manifest:** `js/apps/server/manifest.ts`
- **Settings TCP/IP:** `js/apps/settings-network/{view,store}.ts`
- **IPv6 RA / dual-stack:** `js/vnet/config.ts`, `js/vnet/wan/ipv6-ra.test.ts`

## Module layout (new / touched)

| File | Role | Headless-safe | First milestone |
|---|---|---|---|
| `js/vnet/yore6-addr.ts` | identity-namespaced pubkey ↔ IPv6 | ✅ | M1 |
| `js/vnet/yore6-addr.test.ts` | golden vectors + verify | ✅ | M1 |
| `js/vnet/proxy/types.ts` | `ProxyConn`, `ProxyModule`, `ProxyManifest` | ✅ | M2 |
| `js/vnet/proxy/registry.ts` | scan APPS, port table, `loadProxy` | ✅ | M2 |
| `js/vnet/proxy/registry.test.ts` | conflicts + lazy load | ✅ | M2 |
| `js/vnet/proxy/divert.ts` | prefix match + TCP terminate handoff | ✅ helpers | M3 |
| `js/vnet/proxy/index.ts` | `enableProxy` / `disableProxy` / status | ⚠️ stack | M3–M4 |
| `js/vnet/proxy/DIVERT.md` | how divert hooks into vnet/wan | doc | M3 |
| `js/net-web/proxy-http.ts` | pure HTTP/1.1 over byte streams | ✅ | M6 |
| `js/net-web/proxy-http.test.ts` | GET/POST/405/limits | ✅ | M6 |
| `js/net-web/proxy.ts` | Server plugin: HTTP ↔ webReq + DNS | ⚠️ net-web | M6 |
| `js/apps/server/manifest.ts` | `proxy:` block | — | M6 |
| `js/app-registry.ts` | `AppManifest.proxy` type + docs | — | M2 |
| `js/vnet/index.ts` | enable divert; DNS AAAA from plugins | ⚠️ | M3–M5 |
| `js/apps/settings-network/*` | list yore6 bindings | UI | M7 |

---

# M0 — Docs locked

**Ships when:** design status is `planned`, decisions above match the design doc, and this plan is the authoritative task list.

- [x] **M0.1** Align design doc Decisions + milestone table with this plan.
- [x] **M0.2** Commit `docs(yore6): rewrite plan as milestones M0–M8`
- [x] **M0.3** Lock `name-<fullkey>` DNS + deferred rendezvous under `resolvePeer`

**Acceptance:** design ↔ plan cross-link; CI unaffected.

---

# M1 — Addressing leaf

**Ships when:** any module can map `("net-fs", pubkeyHex) ↔ IPv6` stably, with verify-on-use.

- [x] **M1.1** Implement `js/vnet/yore6-addr.ts` with the constants and API above; document bit layout in the file header.
- [x] **M1.2** `yore6-addr.test.ts` — golden hex ↔ compressed IPv6; round-trip preserves identity + hint; `matches` true for generating key, false for a different key; LAN ULA addresses are not yore6; unknown identity codes reject; normalize pubkey hex (lowercase; reject non-32-hex for net-fs).
- [x] **M1.3** Commit `feat(vnet): yore6 addressing leaf (pubkey ↔ IPv6)`

**Acceptance:** four CI gates green; addressing tests green.

---

# M2 — Manifest plugin registry

**Ships when:** vnet can build a port→plugin table from manifests and lazily load handlers without opening app windows. No packets yet.

- [x] **M2.1** Add `ProxyManifest` / `ProxyModule` / `ProxyConn` in `js/vnet/proxy/types.ts`; extend `AppManifest` in `js/app-registry.ts` with optional `proxy?`; document next to `scripting:` in the registry header.
- [x] **M2.2** `js/vnet/proxy/registry.ts` — `rebuildProxyTable(apps)`, duplicate-port errors, `loadProxy(appId)` (cache like `loadScripting`), `listProxyBindings()` for Settings. Rebuild reads **eager** manifest data only.
- [x] **M2.3** Tests — two fake manifests on :80 → conflict; distinct ports OK; `loadProxy` invokes thunk once; missing `proxy` → null.
- [x] **M2.4** Commit `feat(vnet): proxy plugin registry from app manifests`

**Acceptance:** four CI gates; registry tests green.

---

# M3 — yore6 prefix divert + TCP terminate

**Ships when:** a guest (or fake tap) can complete a TCP handshake to an arbitrary address in `fdcb:0000:0009::/48` and exchange bytes with a host-side duplex — and that traffic never becomes a Wisp CONNECT.

**Approach (locked):** install a **sink** for dest ∈ yore6 `/48` on the vnet enable path. Terminate TCP in JS by reusing / extracting the wan slirp TCP state machine (`js/vnet/wan/slirp.ts`) for sink destinations (not off-LAN uplink). Document the hook points in `js/vnet/proxy/DIVERT.md`. Do not bind one lwIP listener per peer address.

- [x] **M3.1** Write `DIVERT.md` describing where frames/IP payloads are classified (LAN / yore6 sink / wan0) and which wan/slirp pieces are shared vs yore6-specific.
- [x] **M3.2** Implement `js/vnet/proxy/divert.ts` + `enableProxy` stub in `proxy/index.ts`: match yore6 dest, run TCP terminate, yield `{ readable, writable, close }` (+ dest addr/port metadata).
- [x] **M3.3** Wire into `js/vnet/index.ts` on enable/disable (dynamic import OK, same pattern as `guest-services`).
- [x] **M3.4** Integration test — SYN to `toIpv6("net-fs", <fixture>)` on an unused port; handshake; guest writes `hello\n`; sink reads; sink writes `ok\n`; guest reads; FIN clean.
- [x] **M3.5** Regression test — with wan enabled + fake Wisp client, SYN to a yore6 dest produces **no** Wisp CONNECT.
- [x] **M3.6** Commit `feat(vnet): yore6 prefix divert and TCP terminate`

**Acceptance:** four CI gates; M3.4 and M3.5 green; `DIVERT.md` present.

---

# M4 — Plugin dispatch on accept

**Ships when:** an accepted yore6 connection is decoded, port-matched, and handed to `handleConnection` on the owning plugin module.

- [x] **M4.1** On accept in `proxy/index.ts`:
  1. `fromIpv6(dest)` — fail → RST,
  2. lookup port — miss → RST,
  3. plugin `identity` must match decoded identity,
  4. `await loadProxy(appId)` → `handleConnection({ peerKey, port, protocol, socket })`,
  5. plugin throw → close socket; log; do not kill vnet.
- [x] **M4.2** Expose binding list + active connection count on vnet status / `TOPIC_VNET_STATE`.
- [x] **M4.3** Unit test with a **fake** plugin module (echo or fixed response) registered via a test manifest table — no net-web import.
- [x] **M4.4** Commit `feat(vnet): dispatch yore6 connections to manifest proxies`

**Acceptance:** four CI gates; fake-plugin test green.

---

# M5 — DNS AAAA from plugin zones

**Ships when:** `name-<fullkey>.yore.internal` (and `<fullkey>.pk.yore.internal`) resolve to yore6 AAAA **by parsing the key from the label** — no roster. Bare hostnames NXDOMAIN. (Server’s zone registration lands with M6; M5 ships the resolver machinery + tests against a fake plugin zone.)

- [x] **M5.1** Helper `js/vnet/proxy/dns.ts` — for bindings with `dns.zone`, parse query name:
  - `{display}-{32hex}.<zone>` → pubkey = 32hex (display ignored),
  - `{32hex}.pk.<zone>` → pubkey = 32hex,
  - anything else under the zone → NXDOMAIN.
  Answer AAAA = `toIpv6(plugin.identity, pubkey)`. No `listDnsNames` / lobby required for answers.
- [x] **M5.2** Hook `buildDnsRequestHandler` — plugin zones authoritative; never `forwardUpstream` for those suffixes; extend local-suffix / `looksLikeInternetName` as needed. If `@tcpip/dns` cannot return AAAA from the request handler the way it returns A, patch the vendored stack (document in commit) — required for M5.
- [x] **M5.3** Tests — known full-key label → AAAA equals `toIpv6`; display prefix change with same key → same AAAA; bare `alice.<zone>` → NXDOMAIN; `example.com` still forwards when wan up; plugin-zone names never forward.
- [x] **M5.4** Commit `feat(vnet): DNS AAAA for name-fullkey proxy zones`

**Acceptance:** four CI gates; DNS tests green.

---

# M6 — Server / net-web HTTP plugin

**Ships when:** guest HTTP to a peer’s yore6 address or `name-<fullkey>.yore.internal` returns that peer’s Surf page via `webReq`, and net-web has a swappable `resolvePeer` seam.

- [x] **M6.1** `js/net-web/proxy-http.ts` + tests — parse request line/headers/body (Content-Length; reject oversized); write status/headers/body; GET/HEAD/POST; other methods → 405.
- [x] **M6.2** Add `resolvePeer(pubkey)` in net-web (e.g. `client.ts` or small `peers.ts`) wrapping today’s `findPeerByPubkey` / SELF loopback. All `webReq` targeting goes through it. Document: “rendezvous may replace lobby behind this function later.”
- [x] **M6.3** `js/net-web/proxy.ts`:
  - `handleConnection` → HTTP parse → `fetchPage` / `fetchPost` with **full** `conn.peerKey` → HTTP response (200 / 404 / 503 / 504),
  - optional `listDnsNames` for Settings/share sheets only (`hostname-pubkey` labels),
  - start browse bootstrap if needed **without** opening Server/Surf windows.
- [x] **M6.4** On accept path: dest v6 → `fromIpv6` / `matches` against the full key used for fetch (from DNS label or embedded hint + verify). Fail → close without fetch. Do **not** require roster membership for the key to be valid.
- [x] **M6.5** Add `proxy:` to `js/apps/server/manifest.ts` (port 80, `dns.zone: "yore.internal"`, `module: () => import("../../net-web/proxy.ts")`).
- [x] **M6.6** Bun tests with mocked `fetchPage` / `resolvePeer` — GET `/` → 200; POST; offline → 504; verify mismatch skips fetch.
- [x] **M6.7** Commit `feat(server): export net-web yore6 HTTP proxy plugin`

**Acceptance:** four CI gates; plugin tests green. (Real guest demo is M7.)

---

# M7 — Guest demo + Settings

**Ships when:** a real guest can curl a peer Surf page over yore6/DNS, Settings shows the bindings, and divert/fetch is debuggable in-session.

- [x] **M7.1** Settings (`settings-network`) — “P2P proxy” (or Host services extension) listing `listProxyBindings()` (app label, ports, zone, identity). Toolkit only. Playwright screenshots before/after; upload via `scripts/screenshot-upload.sh`; labelled Markdown links in the PR body (no `![]()`).
- [x] **M7.2** Guest demo (PR preview or local dual-peer): Host A serves a Surf page; guest on B (or same host with fixture peer) runs `curl -g "http://[yore6]/"` and `curl http://alice-<fullkey>.yore.internal/`; HTML matches Surf. Document commands + result in the PR. Note sandbox limits if Trystero is blocked.
- [x] **M7.3** Debug flag `localStorage["yore.vnet.yore6Debug"]="1"` → `[vnet-yore6]` logs for divert → decode → load → fetch; leave in-tree.
- [x] **M7.4** Commit `feat(settings-network): show yore6 proxy bindings` (debug can share or follow).

**Acceptance:** four CI gates; screenshots + e2e notes in PR; M6 product path exercised from a guest.

---

# M8 — Further work (after M7)

**Ships when:** follow-ups land cleanly on top of the M0–M7 plugin seam without rewriting yore6. Note: identity unification landed after M7 — all services now share the unified 64-hex Nostr secp256k1 x-only family (`IDENTITY_YORE = "yore"`, code `0x0002`), and source modules moved under `sdk/system/` and `apps/`.

- [x] **M8.1 Sharing / net-fs** — `proxy` on `apps/filer/manifest.ts` (`port: 5640`, `protocol: "9p"`, `dns: { zone: "files.internal" }`), `sdk/system/neighbors/proxy.ts` → `sdk/system/neighbors/internal/proxy.ts` + `proxy-vfs.ts`. Distinct port `:5640` leaves gateway-local VFS 9P on `:564` completely untouched; supports both yore6 single-peer mounts (with `Tattach` pubkey `aname` verification) and gateway multi-peer `/Neighbors` browsing.
- [x] **M8.2 Mail** — `proxy` on `apps/mail/manifest.ts` (`identity: "yore"`, ports `25`/`587` SMTP/Submission + `143` IMAP4rev1, `dns: { zone: "mail.internal" }`), `sdk/system/mail/proxy.ts` → `sdk/system/mail/internal/proxy{,-format,-smtp,-imap}.ts`. Uses unified `IDENTITY_YORE` (64-hex Nostr pubkey), verifies yore6 destination pubkeys on SMTP `RCPT TO`, and restricts IMAP to the local desktop mailbox.
- [x] **M8.3 Pubkey rendezvous** — `sdk/system/web/internal/rendezvous.ts` behind `resolvePeer(pubkey)` in `sdk/system/web/internal/client.ts` + host listener in `sdk/system/web/internal/host.ts`. Uses deterministic opaque per-pubkey topics (`rv-<sha256>`) with BIP-340 signed hellos (`signSystem` / `verifySystem`), bounded LRU room pool + idle eviction, and lobby fallback for mixed-version peers / sidebar discovery. **Zero yore6 or DNS changes required.**
- [x] **M8.4 Optional companions** —
  - [x] **SOCKS5 on the gateway** — RFC 1928 CONNECT server on port `1080` (`sdk/system/vnet/internal/socks5.ts`, registered in `guest-services.ts`), routed through `vnet.hostConnect` (honors lwIP FIB, proxy DNS zones, yore6, and Wisp policy).
  - [x] **Peer port ads in net-web `hello`** — optional `ports?: AdvertisedPort[]` on `HelloPayload` (`sdk/system/web/protocol.ts`), populated from `listProxyBindings()` in `lobby.ts` and exposed via `getServers()` in `sdk/system/web.ts` (backward-compatible with older peers).
  - [x] **TLS / local CA for `*.yore.internal`** — pure WebCrypto per-profile Root CA & X.509 v3 cert minter (`sdk/system/vnet/internal/proxy/tls-x509.ts`, `local-ca.ts`) + RFC 8446 TLS 1.3 server (`tls13.ts`) terminating HTTPS on port `443` (`apps/settings-yorenet/manifest.ts`, `dispatch.ts`) into `sdk/system/web/proxy.ts`, with strict `*.yore.internal` SNI gating and guest CA distribution via `GET /.yore/ca.pem`, `/Ctl` `CAGET`, and 9P YoreFS (`TLS.md`).

---

# Testing strategy

- **bun:** `yore6-addr` goldens (M1); registry conflicts + lazy load (M2); divert handshake + no-Wisp (M3); fake-plugin dispatch (M4); DNS AAAA local vs wan forward (M5); HTTP framing + mocked net-web plugin (M6).
- **Playwright:** Settings bindings (M7).
- **Deploy / dual-peer:** real `webReq` + guest curl/browser (M7). CI green does not replace M7.2.

# Risks

1. **Divert hook complexity (M3)** — wan/slirp extraction must keep LAN and wan0 behavior unchanged; M3.5 guards wan0 leakage; run existing `js/vnet/wan/*.test.ts` as part of M3 acceptance.
2. **Truncated-key collisions in yore6 v6** — mitigated by `matches` + RST; DNS carries the **full** key so naming is collision-free even when v6 embeds a truncation.
3. **LAN trust** — guests fetch as the host’s Trystero identity; document in Server/Settings help.
4. **Cold `resolvePeer`** — lobby miss → 503/504 until rendezvous (M8.3); plugin must bootstrap net-web without UI (M6.3).
5. **`@tcpip/dns` AAAA** — if the request handler cannot return AAAA today, vendor patch lands inside M5 (required).
6. **DNS label length** — `name` + `-` + 32 hex must stay ≤ 63 chars per DNS label; truncate/sanitize display names accordingly when minting share URLs.

# Out of scope (through M7)

- Public clearnet Surf gateway.
- Mesh routing / Yggdrasil interoperability.
- HTTPS.
- Unifying Buzz and net-fs identities.
- Guest kernel changes.
- Replacing host Surf’s `yore://` UI addressing.

# Blog post

Per `.claude/rules/blog-posts.md`, when the implementation PR that completes **M6** (or M7 if same PR) lands, write one `blog/` post in that PR (manifest plugin seam, divert, guest curl demo). Docs-only PRs skip the blog post.

# Self-review (design coverage)

| Design | Milestone |
|---|---|
| Pattern C gateway | Decisions + architecture |
| Shared dumb proxy | `js/vnet/proxy/*` (M2–M4) |
| Manifest `proxy:` | M2 + Server M6 |
| H2 + DNS (`name-<fullkey>`) | M1 + M5 |
| Prefix divert | M3 |
| Server / net-web HTTP | M6 |
| `resolvePeer` seam | M6.2 |
| Guest demo + Settings | M7 |
| Second protocol / rendezvous | M8 |
| wan0 sinkhole / verify / LAN trust | M3.5, M6.4, Risks |
