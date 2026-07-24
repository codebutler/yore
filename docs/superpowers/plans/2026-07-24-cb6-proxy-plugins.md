# cb6 Guest Proxy — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a stock IPv6 guest (Linux, Machines, …) open key-addressed P2P services — starting with peer Surf sites — as ordinary `http://[v6]/…` / `http://alice.surf.internal/…` destinations, via a **shared dumb gateway proxy** on vnet whose **protocol behavior is provided by apps** through a new manifest `proxy:` field.

**Architecture:** Guests already have dual-stack LAN (`10.0.2.0/24` + ULA `fdcb:0:0:2::/64`) and optional wan0 clearnet. We add a **cb6 sink prefix** (separate from the LAN ULA). Traffic to that prefix is **diverted and TCP-terminated on the host** (same family as wan0’s off-LAN terminator — never forwarded to Wisp). Dest IPv6 decodes to `{ identity, pubkey }`; dest port selects a **plugin** registered from `AppManifest.proxy`. The first plugin is **Server → `js/net-web/proxy.ts`** (HTTP ↔ net-web `webReq`). Companion design: [Surf-over-IPv6 design](../specs/2026-07-24-surf-ipv6-p2p-bridge-design.md).

```
guest ─TCP SYN─► lwIP ─(dest ∈ cb6 prefix)─► divert / terminate
                                              │  decode v6 → {identity, pubkey}
                                              │  port → APPS[id].proxy
                                              ▼
                                    load(proxy.module) → handleConnection
                                              │  (Server) net-web fetchPage/Post
                                              ▼
                                         Trystero peer ──► rendered HTML
```

**Tech Stack:** vanilla ES-module / TypeScript pc app (no build step); existing `js/vnet/` (tcpip.js lwIP, DNS, `services.ts` host listeners, wan0 divert pattern); existing `js/net-web/` client + lobby; app registry manifests. `bun test` for addressing + HTTP framing + registry; Playwright for Settings; PR-preview / real guest for e2e (sandbox cannot prove Trystero + guest together).

## Decisions locked (from design Q&A — do not re-open)

- **Pattern C only** — gateway proxy + synthetic IPv6 / DNS. No Yggdrasil/cjdns mesh in the guest. No clearnet public gateway in v1.
- **Shared service is dumb** — `js/vnet/proxy/` owns prefix divert, TCP terminate, dest→key, port→plugin dispatch, DNS zone hooks. It **must not** import `js/net-web/`, `js/mail/`, `js/net-fs/`, or any `js/apps/*`.
- **Plugins via manifests** — eager `proxy: { identity, listen, dns?, module }` on `AppManifest`; lazy `module()` thunk (same seam as `scripting:`). Handlers must load **without** `create()` / opening a window; no DOM at module load.
- **First plugin owner = Server** (not Surf, not a synthetic `net-web` registry row). Implementation lives at `js/net-web/proxy.ts`; declaration on `js/apps/server/manifest.ts`.
- **One `proxy` object per app for v1** — not `proxies[]`. Revisit only if a single app must expose unrelated protocols with different identity families.
- **Addressing = H2 + DNS** — embed truncated key material under a dedicated **cb6 `/48`** (80-bit payload + identity nibble/version); **plus** human DNS names (`alice.surf.internal` → AAAA). On accept, **verify** live peer pubkey hashes to dest v6; mismatch → RST. Full-key-in-DNS-only (H3) is not sufficient alone (breaks `http://[v6]`).
- **Identity namespacing now; unify later** — `cb6-addr` takes an `identity` family (`"net-fs" | "ed25519" | …`). Eric’s identity merge is a separate change; this plan must not block on it and must not conflate key spaces.
- **DNS names are global** for v1 — `alice.surf.internal` from the net-web roster (first-wins / last-wins documented; pubkey-literal names as escape hatch). No pairwise `alice.pk.<self>.internal` yet.
- **Termination = prefix divert**, not `tcp.listen` per peer address. Same conceptual family as wan0’s off-LAN path; cb6 prefix is a **sink**, never wan0.
- **Default on** when vnet is enabled and the plugin’s backend can run (net-web lobby up is best-effort — cold miss → 503/504, not a hard gate to register the binding).
- **HTTP only in v1 ship** — ports 80 and 8080 via Server plugin. Sharing/9P, Mail, etc. are **fast-follow** (Phase 8+), but the registry must already support a second plugin without hard-coding ports in vnet.
- **TLS out of v1** — guests trust the LAN gateway like `http://10.0.2.1`.
- **No SOCKS required for v1** — transparent TCP is the product; SOCKS5 may be a later companion.

## Global Constraints

- **No cross-app imports.** Gateway discovers plugins via `APPS` / manifest thunks only. Net-web proxy may import `js/net-web/*` and shared leaves; it must not import `js/apps/server` or `js/apps/surf`.
- **All new shared code is TypeScript** under `js/vnet/proxy/`, `js/vnet/cb6-addr.ts`, and `js/net-web/proxy.ts` (+ small HTTP helpers). Strict-checked by root `tsconfig.json`. Pure modules importable headless under `bun test`.
- **cb6 must never egress wan0.** Destinations in the cb6 prefix are sinkholed; forwarding them to Wisp is an SSRF-class bug. Tests must assert this.
- **Guest LAN ULA stays `fdcb:0:0:2::/64`.** cb6 uses a **different** prefix under the `fdcb::/16` vanity (locked below) so SLAAC LAN traffic and overlay addresses never collide.
- **Existing host services** (`services.ts` :564 9P local VFS, :1024 /Ctl) stay on the **gateway IP** (`10.0.2.1` / `fdcb:0:0:2::1`). Peer 9P-over-cb6 is a later plugin and must not steal the local :564 listener semantics.
- **UI primitives only** in any Settings surface — toolkit / tokens / VT323 / shadow isolation (`.claude/rules/gui-apps.md`).
- **Stage by explicit path**; never `git add -A`/`-a`. Conventional commits (`feat(vnet):`, `feat(net-web):`, `feat(server):`). Commit per task.
- **Network IDs use `"cb"`**, not `"codebutler"`.
- **Four CI gates** before push: `bun run lint && bun run format:check && bun run typecheck && bun test`.

## Addressing constants (verbatim — lock in `cb6-addr.ts`)

```
# Guest LAN (existing — do not change)
fdcb:0000:0002::/64     bridge / SLAAC

# cb6 overlay sink (new)
fdcb:0000:0009::/48     cb6 prefix (divert + terminate here)
  bits: 48-bit prefix | 16-bit identity+version | 64-bit key material (H2: 80-bit
        embed if we use /48 with 80 bits in the IID — implement exactly as
        documented in cb6-addr.ts header; tests freeze the byte layout)
```

- Identity code for `"net-fs"` = `0x0001` (version nibble included in that field — document in file header).
- Encode/decode API: `toIpv6(identity, pubkeyHex) → string`, `fromIpv6(addr) → { identity, pubkeyHint } | null`, `matches(identity, pubkeyHex, addr) → boolean` (full-key verify after roster lookup).
- Pubkeys today are 32-hex (128-bit random). Embedding is **truncated**; collisions are handled by `matches` + RST, not by pretending the map is injective.

## Reference patterns (read before starting)

- **Design:** `docs/superpowers/specs/2026-07-24-surf-ipv6-p2p-bridge-design.md` (proxy plugins section).
- **Manifest + scripting thunk:** `js/apps/calc/manifest.ts` + `js/wren/app-dispatch.ts` `loadScripting`.
- **Host TCP listeners today:** `js/vnet/services.ts` (`registerService` / `attachAll`) — pattern for “port → onConnection”, but **gateway-IP only**; cb6 needs prefix divert instead.
- **Off-LAN divert / terminate:** `js/vnet/wan/{wan,slirp}.ts` — conceptual model for “don’t bridge this prefix; terminate in JS.”
- **DNS request handler:** `js/vnet/index.ts` `buildDnsRequestHandler` — extend for AAAA + dynamic plugin zones; keep `*.internal` authoritative and out of wan forward (`looksLikeInternetName`).
- **Net-web client path:** `js/net-web/{index,client,lobby,protocol}.ts` — `fetchPage` / `fetchPost` / `getServers` / `onServersChanged`.
- **Server manifest:** `js/apps/server/manifest.ts`.
- **Settings TCP/IP:** `js/apps/settings-network/{view,store}.ts` (Host services group).
- **IPv6 RA / dual-stack:** `js/vnet/config.ts` `gatewayCidr6`, `js/vnet/wan/ipv6-ra.test.ts`.

## Module layout (new / touched)

| File | Role | Headless-safe |
|---|---|---|
| `js/vnet/cb6-addr.ts` | identity-namespaced pubkey ↔ IPv6 | ✅ pure |
| `js/vnet/cb6-addr.test.ts` | stable vectors + collision/verify | ✅ |
| `js/vnet/proxy/types.ts` | `ProxyConn`, `ProxyModule`, `ProxyManifest` | ✅ |
| `js/vnet/proxy/registry.ts` | scan APPS, port→plugin table, `loadProxy(id)` | ✅ (inject APPS in tests) |
| `js/vnet/proxy/registry.test.ts` | conflict detection, lazy load once | ✅ |
| `js/vnet/proxy/divert.ts` | prefix match + handoff to terminator | ✅ pure helpers |
| `js/vnet/proxy/http-socket.ts` | optional shared byte helpers if useful; prefer keeping HTTP parse **inside** net-web plugin | ✅ |
| `js/vnet/proxy/index.ts` | `enableProxy` / `disableProxy` / status; wire divert↔registry | ⚠️ needs stack hooks |
| `js/net-web/proxy.ts` | Server plugin: HTTP ↔ webReq + DNS names | ⚠️ may touch IDB/net via net-web |
| `js/net-web/proxy-http.ts` | pure HTTP/1.1 request/response over byte streams | ✅ |
| `js/net-web/proxy-http.test.ts` | GET/POST/405/chunk limits | ✅ |
| `js/apps/server/manifest.ts` | add `proxy:` block | — |
| `js/app-registry.ts` | `AppManifest.proxy` type + header docs | — |
| `js/vnet/index.ts` | install divert on enable; DNS AAAA from plugins | ⚠️ |
| `js/apps/settings-network/*` | list cb6 bindings / toggle (Phase 7) | UI |

---

# PHASE 0 — Spec alignment

Goal: design doc points at this plan; locked decisions above are reflected; no code yet.

- [ ] **0.1 Update design status** → mark the design doc **Status:** planned; link this plan; copy the locked decisions (H2+DNS, Server owner, prefix divert, global DNS) into a short “Decisions” subsection so the spec and plan don’t drift.
- [ ] **0.2 Commit** `docs(cb6): link implementation plan; lock addressing decisions`

**Phase-0 gates:** docs only; no CI impact.

---

# PHASE 1 — Leaf addressing (`cb6-addr`)

Goal: stable, bun-tested pubkey ↔ IPv6 with identity namespacing. No network I/O.

- [ ] **1.1 Implement `js/vnet/cb6-addr.ts`.** Export:
  - `CB6_PREFIX = "fdcb:0000:0009::/48"` (and byte helpers),
  - `IDENTITY_NET_FS = "net-fs"` (+ numeric code),
  - `toIpv6(identity, pubkeyHex)`,
  - `fromIpv6(addr)` → `{ identity, pubkeyHint } | null` (null if outside prefix / bad version),
  - `matches(identity, pubkeyHex, addr)`,
  - `isCb6Address(addr)`.
  Document the exact bit layout in the file header (frozen contract). Normalize pubkey hex (lowercase, reject non-32-hex for net-fs).
- [ ] **1.2 Tests** → `cb6-addr.test.ts`. Fixed vectors (golden hex ↔ compressed IPv6 strings); round-trip `toIpv6`→`fromIpv6` preserves identity + hint; `matches` true for the generating key and false for a different key that somehow shares a hint; addresses in `fdcb:0:0:2::/64` are **not** cb6; unknown identity codes reject.
- [ ] **1.3 Commit** `feat(vnet): cb6 addressing leaf (pubkey ↔ IPv6)`

**Phase-1 gates:** four CI gates; addressing tests green.

---

# PHASE 2 — Manifest `proxy:` + registry

Goal: typed manifest field, scan APPS, lazy load, port conflict detection — still no packets.

- [ ] **2.1 Types** → `js/vnet/proxy/types.ts` + extend `AppManifest` in `js/app-registry.ts` with optional `proxy?: ProxyManifest`. Document in the registry header comment next to `scripting:`.
- [ ] **2.2 Registry** → `js/vnet/proxy/registry.ts`:
  - `rebuildProxyTable(apps)` → `Map<port, { appId, identity, protocol, dns?, load }>`,
  - throw or collect errors on duplicate ports,
  - `loadProxy(appId)` caches `Promise.resolve(thunk())` like `loadScripting`,
  - `listProxyBindings()` for Settings / status.
  Do **not** import app modules at rebuild time — only read eager manifest data.
- [ ] **2.3 Tests** → two fake manifests claiming :80 → conflict; distinct ports OK; `loadProxy` invokes thunk once; missing `proxy` → null.
- [ ] **2.4 Optional lint gate** — if easy, add a small bun test (or oxlint-free check script) that imports real `APPS` and asserts no port collisions among declared `proxy.listen` entries. Skip if it forces loading every app module graph uncomfortably; the unit test with fixtures is required either way.
- [ ] **2.5 Commit** `feat(vnet): proxy plugin registry from app manifests`

**Phase-2 gates:** four CI gates; registry tests green.

---

# PHASE 3 — SPIKE: prefix divert + TCP terminate

Goal: prove we can terminate a guest TCP connection whose **dest is an arbitrary address inside `fdcb:0000:0009::/48`**, without listening on that address in lwIP and without sending it to wan0.

**Why a spike:** today’s `services.ts` only `tcp.listen({ port })` on the stack (gateway IP). wan0 terminates **off-LAN** frames on the TUN path. cb6 destinations are neither “gateway local service” nor “internet.” We need an explicit sink.

**Acceptance (one path must land):**

- **PASS A — Frame/TUN divert:** packets (or IP payloads) with dest ∈ cb6 `/48` are intercepted before wan0; a JS TCP state machine (reuse/adapt wan slirp **or** a thinner accept path) completes handshake with the guest and yields a `ProxyConn`-shaped byte duplex. Prefer reusing patterns from `js/vnet/wan/slirp.ts` rather than inventing a third TCP SM if feasible.
- **PASS B — lwIP listen wildcard / demux:** if tcpip.js can accept SYNs for a whole prefix (or we can install a catch-all), use that and skip a second TCP SM — document the API used.
- **FAIL:** cannot terminate without binding each peer address → stop and escalate (do not ship DNS-only H3 as a silent downgrade without Eric).

Spike deliverables: short note in `js/vnet/proxy/DIVERT.md` (chosen approach + rejected options) + a **bun integration test** that drives a fake guest tap through handshake to a sink address and reads/writes bytes.

- [ ] **3.1 Investigate** tcpip.js listen/routing hooks + wan0 divert points (`js/vnet/index.ts` enable path, `wan.ts`, bridge vs TUN). Record findings in `DIVERT.md`.
- [ ] **3.2 Implement minimal divert + terminate** for IPv6 TCP only (HTTP not required yet) under `js/vnet/proxy/divert.ts` + wiring stub in `proxy/index.ts`.
- [ ] **3.3 Integration test** — guest SYN to `toIpv6("net-fs", <fixture>)` port 9 (or 80); sink accepts; guest writes `hello\n`; sink reads it; sink writes `ok\n`; guest reads it; FIN clean.
- [ ] **3.4 Assert cb6 does not hit wan0** — with wan enabled + fake wisp, a SYN to a cb6 dest must **not** produce a Wisp CONNECT.
- [ ] **3.5 Commit** `feat(vnet): cb6 prefix divert + TCP terminate (spike)`

**Phase-3 gates:** four CI gates; divert integration test green; `DIVERT.md` present.

---

# PHASE 4 — Wire shared proxy service

Goal: on vnet `enable()`, build plugin table, enable divert, dispatch accepted conns to `handleConnection`.

- [ ] **4.1 `enableProxy` / `disableProxy`** in `js/vnet/proxy/index.ts`. On accept:
  1. `fromIpv6(dest)` — fail → RST,
  2. lookup port in table — miss → RST,
  3. identity must match plugin’s `identity`,
  4. `loadProxy(appId)` → `handleConnection({ peerKey, port, protocol, socket })`,
  5. plugin throw → close socket; log; do not kill vnet.
  For v1, `peerKey` may be the **hint** until Phase 5/6 verify against roster via `matches` (plugin or shared layer — prefer shared layer calling an optional `resolvePeer(hint) → fullKey | null` injected from DNS/roster glue so vnet still doesn’t import net-web).
- [ ] **4.2 Hook `js/vnet/index.ts`** — after stack up / host services attach, `rebuildProxyTable(APPS)` + `enableProxy`. On disable, `disableProxy`. Dynamic-import proxy module so `vnet/index` stays light if needed (same pattern as `guest-services`).
- [ ] **4.3 Status** — expose binding list + active conn count on vnet status / `TOPIC_VNET_STATE` for Settings later.
- [ ] **4.4 Commit** `feat(vnet): enable manifest proxy dispatch on cb6 divert`

**Phase-4 gates:** four CI gates; unit test with a fake plugin module that echoes HTTP-ish bytes.

---

# PHASE 5 — DNS zones from plugins

Goal: `alice.surf.internal` → AAAA of Alice’s cb6 address; no A required.

- [ ] **5.1 Extend DNS handler** in `js/vnet/index.ts` (or a small `js/vnet/proxy/dns.ts` helper) so that for `type === "AAAA"` (and optionally `A` → NXDOMAIN/no answer for cb6-only names):
  - if name is `*.<zone>` for a registered plugin `dns.zone`, resolve label → pubkey via that plugin’s `listDnsNames()` (lazy-load module on first zone query, then cache + `onDnsNamesChanged`),
  - answer AAAA = `toIpv6(plugin.identity, pubkey)`,
  - unknown label → NXDOMAIN,
  - **never** forward `*.surf.internal` (or any plugin zone) to wan0 — treat as local suffix (extend `looksLikeInternetName` / local suffix list if needed).
- [ ] **5.2 Pubkey-literal escape hatch** — `<32hex>.pk.surf.internal` (or under the plugin zone) resolves without roster. Useful for tests and bookmarks.
- [ ] **5.3 Tests** — fake plugin with `listDnsNames`; query AAAA; assert address equals `toIpv6`; roster change updates answer; `example.com` still forwards when wan up; `alice.surf.internal` never calls forward.
- [ ] **5.4 Commit** `feat(vnet): DNS AAAA for proxy plugin zones`

**Phase-5 gates:** four CI gates; DNS tests green.

---

# PHASE 6 — Server / net-web HTTP plugin (the product)

Goal: guest `GET http://[cb6]/` / `http://alice.surf.internal/` returns a peer’s Surf page via `webReq`.

- [ ] **6.1 Pure HTTP framing** → `js/net-web/proxy-http.ts` + tests. Parse request line + headers + body (Content-Length; reject oversized); write status + headers + body. No chunked requirement for v1 if net-web responses are sized. Support GET/HEAD/POST; other methods → 405.
- [ ] **6.2 Plugin** → `js/net-web/proxy.ts`:
  - `handleConnection`: parse HTTP → `fetchPage` / `fetchPost` with `conn.peerKey` (full key after verify) → map net-web result to HTTP (200 + body, 404, 503/504 on offline/timeout),
  - `listDnsNames` / `onDnsNamesChanged` from `getServers` / `onServersChanged` (hostname → pubkey; skip empty hostnames),
  - ensure net-web bootstrap/lobby is started if needed for browse (reuse `ensureNetworkForBrowse` or equivalent — do **not** open Server/Surf windows).
- [ ] **6.3 Peer key verify** — before fetch, resolve hint→full key from roster (self + peers); `matches("net-fs", fullKey, destAddr)`; fail → close without fetch.
- [ ] **6.4 Server manifest** — add the `proxy:` block exactly as in the design (ports 80/8080, `dns.zone: "surf.internal"`, `module: () => import("../../net-web/proxy.ts")`).
- [ ] **6.5 Bun tests** — with mocked `fetchPage`/`getServers`, a fake `ProxyConn` socket round-trips GET `/` → 200 body; POST path; offline → 504; verify mismatch closes without calling fetch.
- [ ] **6.6 Commit** `feat(server): export net-web cb6 HTTP proxy plugin`

**Phase-6 gates:** four CI gates; plugin tests green. (Guest e2e is Phase 7.)

---

# PHASE 7 — Guest demo + Settings polish

Goal: prove it on a real guest; surface bindings in TCP/IP settings.

- [ ] **7.1 Settings — Host services / new “P2P proxy” group** in `settings-network`: list bindings from `listProxyBindings()` (app label, ports, zone, identity). Optional per-binding enable later; v1 can be display-only + rely on vnet enable. Toolkit only; screenshots before/after uploaded via `scripts/screenshot-upload.sh`, linked in the PR body (labelled Markdown links, no `![]()`).
- [ ] **7.2 Manual / deploy e2e** (PR preview or local with two browsers):
  1. Host A serves a Surf page (Weave publish + Server on),
  2. Host B (or same host with a fixture peer) has vnet + guest,
  3. Guest: `curl -g "http://[cb6-of-A]/"` and/or `curl http://<hostname>.surf.internal/`,
  4. Confirm HTML matches what Surf shows for that peer.
  Document commands + result in the PR. Sandbox alone is insufficient if Trystero relays are blocked — say so explicitly.
- [ ] **7.3 Failure UX** — peer missing → NXDOMAIN or TCP fail fast; no multi-minute hang. Add a debug flag `localStorage["cb.vnet.cb6Debug"]="1"` with `[vnet-cb6]` prefixed logs along divert → decode → load → fetch (leave in-tree per CLAUDE.md instrumentation rule).
- [ ] **7.4 Commit** `feat(settings-network): show cb6 proxy bindings` (+ follow-up commit for debug if split)

**Phase-7 gates:** four CI gates; screenshots in PR; e2e notes in PR.

---

# PHASE 8 — Fast-follow (designed, not required to close v1)

Ship as separate PRs after v1 is merged; listed here so the registry isn’t painted into a corner.

- [ ] **8.1 Second plugin proof** — Sharing / net-fs: `proxy` on `settings-sharing` (or filer-adjacent owner), `js/net-fs/proxy.ts`, port **other than** local gateway :564 **or** carefully demux peer-cb6 :564 vs gateway-local :564. Prefer a distinct port or path for v1 of this follow-up if demux is sharp. Goal: prove port table isn’t hard-coded in vnet.
- [ ] **8.2 Mail sketch** — `identity: "ed25519"`, ports 25/587, `mail.internal` — only after identity namespace in `cb6-addr` is proven with a second family test vector.
- [ ] **8.3 SOCKS5 companion** (optional) — for tools that want an explicit proxy instead of transparent cb6.
- [ ] **8.4 Peer port advertisement in net-web `hello` — optional; host still only accepts ports some **local** manifest claims.
- [ ] **8.5 TLS / local CA for `*.surf.internal`** — optional polish.

---

# Testing strategy

- **bun (pure):** `cb6-addr` vectors; registry conflicts + lazy load; HTTP framing; plugin handleConnection with mocked net-web; DNS AAAA local zone vs wan forward; divert integration (Phase 3); **cb6 never produces Wisp CONNECT**.
- **Playwright:** Settings bindings list (toggle if present). Pierce via `win.$root`.
- **Deploy / dual-peer e2e:** real `webReq` path + guest curl/browser. Not substitutable by CI green alone.

# Risks & spikes

1. **SPIKE (Phase 3) — prefix divert / TCP terminate** — highest technical risk; blocks Phases 4–7. Escalation path is documented above (no silent H3-only ship).
2. **Truncated-key collisions** — mitigated by `matches` + RST; document that bookmarks of raw v6 are “verify on use.”
3. **Hostname collisions** on global `*.surf.internal` — first/last wins; pubkey-literal DNS is the disambiguator.
4. **LAN trust / SSRF** — guests act as the host’s Trystero identity; cb6 must not hairpin to wan0; document in Server/Settings help blurb.
5. **net-web not yet lobbied** when guest connects — plugin must start browse bootstrap; avoid opening UI.
6. **tcpip.js AAAA local answers** — confirm `@tcpip/dns` `request` handler can return AAAA the way we return A today; if not, spike a small patch or alternative response path (blocks Phase 5).
7. **Identity unify (Eric, separate)** — when net-fs moves to Ed25519, bump cb6 version nibble and keep decode backward-compatible or document a flag day.

# Out of scope (v1)

- Public clearnet Surf gateway (tor2web-style).
- Mesh routing / Yggdrasil interoperability.
- HTTPS.
- Unifying Buzz and net-fs identities (separate project).
- Changing guest kernels.
- Replacing Surf’s `surf://` UI addressing inside the host browser.

# Blog post

Per `.claude/rules/blog-posts.md`, when the **implementation** PR that ships Phase 6+ lands, write a `blog/` post in that same PR (goal, divert spike dead ends, manifest plugin seam, guest curl demo). Docs-only plan/spec PRs skip the blog post.

# Self-Review (against the design)

| Design section | Plan coverage |
|---|---|
| Pattern C gateway | Decisions + architecture diagram |
| Shared dumb proxy | `js/vnet/proxy/*`, no net-web import |
| Manifest `proxy:` | Phase 2 + Server Phase 6 |
| Server / net-web first plugin | Phase 6 |
| H2 + DNS addressing | Locked decisions + Phase 1 + 5 |
| Identity namespacing | `cb6-addr` identity param; Mail fast-follow |
| Prefix divert | Phase 3 spike |
| DNS `*.surf.internal` | Phase 5 |
| Guest demo | Phase 7 |
| Second protocol | Phase 8.1 |
| Security (wan0 sinkhole, verify, LAN trust) | Constraints + tests + Phase 6.3 / 3.4 |

Placeholder scan: the only intentional unknown is **Phase 3 divert mechanism** (SPIKE with PASS A/B). DNS AAAA support in `@tcpip/dns` is a named risk with a patch fallback. Everything else is bounded work against existing seams.
