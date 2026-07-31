# Buzz IRC + OSCAR Guest Proxy — Implementation Plan

> **For agentic workers:** execute milestone-by-milestone. Steps use checkbox
> (`- [ ]`) syntax. Do not start a milestone until its dependencies’ acceptance
> criteria are green.

**Goal:** Stock IRC clients and **classic AIM (Win XP / Mac OS 8–9 era)** inside
TCP/IP guests reach the Buzz P2P mesh via the existing yore6/gateway proxy seam —
headless Buzz service, gateway-first listens, IRC `:6667` + OSCAR `:5190`(+),
channels included.

**Architecture:** Reuse Pattern C from the Surf proxy. Dumb `js/vnet/proxy/`
dispatches by port; Buzz’s manifest declares `proxy:`; `js/buzz/proxy/` speaks
IRC and OSCAR on the wire and maps to `js/buzz/service` → net/presence/protocol.
Companion design: [Buzz IRC/OSCAR design](../specs/2026-07-26-buzz-irc-oscar-proxy-design.md).

```
guest AIM / IRC ─TCP─► gateway listen / DNS hijack
                         │
                         ▼
              load(buzz.proxy.module).handleConnection
                         │
              irc facade │ oscar FLAP/SNAC subset
                         ▼
              ensureBuzzService() → Trystero yore-buzz-*
```

**Tech stack:** TypeScript ES modules (no build); existing `js/vnet/proxy/`,
`js/buzz/*`, `js/network/*`. `bun test` for framing/leaves; Playwright + real
guest (Wine AIM / Machines) for e2e — sandbox cannot prove Trystero + classic
AIM together.

## Milestone map

| Milestone | Ships when… | Depends on |
|-----------|-------------|------------|
| **B0** | Design + this plan locked | — |
| **B1** | `buzz` yore6 identity + 64-hex DNS parse helpers + Oscar name hijack table | B0 |
| **B2** | Headless `ensureBuzzService()` (app optional) | B0 |
| **B3** | Manifest `proxy:` + gateway listens + Settings row | B1, B2 |
| **B4** | IRC MVP: register, IM, JOIN/PART/LIST/NAMES | B3 |
| **B5** | OSCAR MVP: auth, BOS, buddies, IM (AIM 5.1) | B3 |
| **B6** | OSCAR chat rooms + IRC polish + Mac AIM 4 DNS path | B4, B5 |
| **B7** | Docs/Settings URLs, guest recipe, blog post | B6 |

## Decisions locked (do not re-open)

- Pattern C; gateway-first; service decoupled from Buzz UI.
- **OSCAR not TOC2** — target AIM 4.x–5.x on XP / Mac OS 8–9.
- Channels in v1 (IRC + Oscar chat).
- Per-connection ephemeral guest identity (not host); LAN trust; lobby discovery.
- `identity: "buzz"` / code `0x0002`; 64-hex keys use split DNS labels when peer URLs exist.
- Hijack `login.oscar.aol.com` (+ kin) to gateway for clients that cannot set Host.
- Four CI gates before push; stage by explicit path; conventional commits
  (`feat(buzz):`, `feat(vnet):`, `docs(buzz):`).

## Reference patterns

- Surf proxy plugin: `js/net-web/proxy.ts`, `js/apps/server/manifest.ts`
- Proxy types: `js/vnet/proxy/types.ts`
- Addressing: `js/vnet/yore6-addr.ts`
- DNS zones: `js/vnet/proxy/dns.ts`
- Gateway listen: `js/vnet/services.ts`, `ensureGatewayHttpListen` pattern
- Buzz lobby: `js/buzz/net.ts`, `js/buzz/presence.ts`, `js/buzz/protocol.ts`
- Rooms: `js/apps/buzz/rooms.ts` (hoist any wire helpers the proxy needs into
  `js/buzz/` — **no** proxy → `js/apps/buzz` import)
- Settings TCP/IP: `js/apps/settings-network/`
- External protocol oracle (read-only): Open OSCAR / RetroAIM docs — do **not**
  vendor the Go server; reimplement the subset we need in TS

## Module layout (new / touched)

| File | Role | Headless | Milestone |
|------|------|----------|-----------|
| `docs/superpowers/specs/2026-07-26-buzz-irc-oscar-proxy-design.md` | Design | doc | B0 |
| `docs/superpowers/plans/2026-07-26-buzz-irc-oscar-proxy.md` | This plan | doc | B0 |
| `js/vnet/yore6-addr.ts` | `IDENTITY_BUZZ` + 64-hex normalize | ✅ | B1 |
| `js/vnet/proxy/dns.ts` | Split-label 64-hex parse; Oscar hijack names | ✅ | B1 |
| `js/buzz/service.ts` | `ensureBuzzService` / release / status | ⚠️ net | B2 |
| `js/apps/buzz/index.ts` | Sign-on takes service ref | UI | B2 |
| `js/apps/buzz/manifest.ts` | `proxy:` block | — | B3 |
| `js/buzz/proxy/index.ts` | `handleConnection` demux | ⚠️ | B3 |
| `js/buzz/proxy/irc/*.ts` | IRC facade + tests | mostly ✅ | B4 |
| `js/buzz/proxy/oscar/*.ts` | FLAP/SNAC subset + tests | mostly ✅ | B5–B6 |
| `js/buzz/proxy/session.ts` | Shared nick↔pubkey, room joins | ⚠️ | B4 |
| `js/apps/settings-network/*` | Buzz proxy URLs / AIM hijack note | UI | B3, B7 |

---

# B0 — Docs locked

**Ships when:** design status is `planned`, decisions match this plan.

- [x] **B0.1** Design doc committed with locked decisions (OSCAR, gateway-first,
      decoupled service, channels, XP/Mac8 targets).
- [x] **B0.2** This plan committed with milestone checkboxes.
- [x] **B0.3** Cross-link from yore6 design “Other protocols” Buzz row (stale
      `js/buddies` / XMPP) to this design — one-line pointer, no rewrite of M8.

**Acceptance:** design ↔ plan agree; CI unaffected.

---

# B1 — Addressing + DNS helpers

**Ships when:** `"buzz"` identity encodes/decodes; 64-hex labels parse; Oscar
hijack name list is a pure tested table.

- [x] **B1.1** Add `IDENTITY_BUZZ = "buzz"`, code `0x0002` to `yore6-addr.ts`.
      Support 64-hex pubkey normalize for buzz (keep 32-hex for `net-fs`).
      Embed = first 8 bytes of the 32-byte key; `matches()` verifies full key.
- [x] **B1.2** DNS helpers: parse `name-<32>.<32>.buzz.internal` and
      `<32>.<32>.pk.buzz.internal`; extend `formatProxyNodeUrl` for 64-hex
      (or add `formatBuzzProxyNodeUrl`). Golden tests.
- [x] **B1.3** Pure module `js/buzz/proxy/oscar-hosts.ts` listing
      `login.oscar.aol.com`, `oscar.aol.com`, … → “answer gateway”. Wire into
      vnet DNS in B3; tests only assert the table + matcher in B1.
- [x] **B1.4** Commit `feat(vnet): buzz yore6 identity + 64-hex DNS helpers`

**Acceptance:** `bun test` for yore6-addr + dns helpers green; four gates green.

---

# B2 — Headless Buzz service

**Ships when:** lobby+presence can run with no Buzz window; app sign-on uses
the same service.

- [x] **B2.1** Add `js/buzz/service.ts`: refcounted `ensureBuzzService()` /
      `releaseBuzzService()`; wraps `joinLobby` + presence `start`/`stop`;
      exports `getServiceStatus()`, `resolvePeer(pubkey)` seam (roster lookup).
- [x] **B2.2** Refactor `js/apps/buzz` sign-on / sign-off to take/release a
      service ref instead of owning lobby lifecycle alone. No behavior change
      for interactive users.
- [x] **B2.3** Unit/integration test: ensure → roster APIs callable → release
      tears down when no app ref (mock network where needed).
- [x] **B2.4** Commit `feat(buzz): headless ensureBuzzService for proxy`

**Acceptance:** Buzz app still signs on/off cleanly in Playwright smoke; service
module imports without DOM.

---

# B3 — Proxy registration + listens

**Ships when:** guest SYN to gateway `:6667` / `:5190` reaches
`js/buzz/proxy` `handleConnection`; Settings shows the bindings.

- [x] **B3.1** `proxy:` on `js/apps/buzz/manifest.ts` (irc 6667, oscar 5190,
      plus placeholder companion ports once B5 locks the redirect table).
- [x] **B3.2** `js/buzz/proxy/index.ts` — `handleConnection` switches on
      `conn.protocol` / port; calls `ensureBuzzService()`; stubs that send a
      clear banner then close are OK until B4/B5.
- [x] **B3.3** Register gateway listens (mirror `ensureGatewayHttpListen`) so
      IPv4/ULA guests hit the plugin without yore6. Wire Oscar hijack names into
      `buildDnsRequestHandler`.
- [x] **B3.4** Settings → TCP/IP: show IRC/AIM gateway endpoints + short note
      about `login.oscar.aol.com` hijack.
- [x] **B3.5** Commit `feat(buzz): register IRC/OSCAR gateway proxy`

**Acceptance:** port table lists buzz bindings; DNS hijack answers in unit
tests; Settings screenshot.

---

# B4 — IRC MVP

**Ships when:** guest IRC client can register, see roster nicks, IM a peer,
join a Buzz room.

- [x] **B4.1** Pure IRC framing/parser (`js/buzz/proxy/irc/`) + bun tests
      (PING/PONG, PRIVMSG split, safe line limits).
- [x] **B4.2** Session: nick ↔ pubkey map; `PRIVMSG` ↔ IM; presence →
      JOIN/QUIT notifications to the IRC client.
- [x] **B4.3** Channels: `JOIN`/`PART`/`LIST`/`NAMES`/`TOPIC` ↔ Buzz rooms
      (hoist room wire helpers into `js/buzz/` if still app-private).
- [x] **B4.4** AWAY + CTCP ACTION; WHOIS with pubkey.
- [x] **B4.5** Commit `feat(buzz): IRC gateway facade over Buzz service`

**Acceptance:** scripted TCP client or guest irssi against `10.0.2.1:6667`
exchanges IM with a second peer (PR preview / dual-session). Bun tests for
parser.

---

# B5 — OSCAR MVP (AIM 5.1 sign-on + IM)

**Ships when:** Windows AIM **5.1.x** pointed at the gateway signs on, sees
buddies from the Buzz roster, and can IM.

- [x] **B5.1** FLAP framing leaf + bun tests.
- [x] **B5.2** Auth/sign-on SNAC subset: accept any password; issue local
      cookie; **BOS redirect** to gateway ports we listen on. Lock companion
      port list from a real AIM 5.1 connection trace; update manifest `listen`.
- [x] **B5.3** Buddy list + presence SNACs ← roster; updates on
      `yore.buzz.presence.changed`.
- [x] **B5.4** ICBM IM (+ typing if cheap) ↔ `sendIm` / `recvIm`.
- [x] **B5.5** Away/location ↔ Buzz status.
- [x] **B5.6** Commit `feat(buzz): OSCAR subset for classic AIM over gateway`
- [x] **B5.7** Manual/Playwright-adjacent demo notes: Wine or XP guest, AIM
      5.1 Host=`10.0.2.1` Port=`5190`.

**Acceptance:** AIM 5.1 signs on and IMs a Buzz peer; framing tests green.
Debug flag: `localStorage["yore.buzz.oscarDebug"]="1"` → `[buzz-oscar]` logs
along the whole pipeline (leave in-tree).

---

# B6 — Channels + Mac path

**Ships when:** Oscar chat rooms work; Mac AIM 4.x can connect via DNS hijack;
IRC polish complete.

- [x] **B6.1** Oscar chat foodgroup subset ↔ Buzz rooms (create/join/send/leave).
- [x] **B6.2** Verify Mac AIM 4.x path: no Host UI → `login.oscar.aol.com`
      hijack only; fix extra hostnames/ports the client probes.
- [x] **B6.3** IRC nick collision policy + edge cases; shared session helpers
      with Oscar.
- [x] **B6.4** Commit `feat(buzz): OSCAR chat rooms + classic Mac DNS path`

**Acceptance:** AIM chat room ↔ Buzz `#slug`; Mac 4.x sign-on documented;
gates green.

---

# B7 — Polish + narrative

**Ships when:** Settings copy-paste endpoints; help blurb; blog post in-branch.

- [x] **B7.1** Settings: copy `irc://…`, AIM host/port, hijack explanation.
- [x] **B7.2** `js/apps/buzz/help.md` (or settings help) — short “Guest IRC /
      classic AIM” section.
- [x] **B7.3** Blog post via `session-blog-post` skill (same PR).
- [x] **B7.4** Update yore6 design Buzz row pointer if not done in B0.3.

**Acceptance:** labelled screenshot links in PR; blog present; gates green.

---

## Testing strategy

| Layer | How |
|-------|-----|
| FLAP / IRC / DNS / yore6-addr | `bun test` pure leaves |
| Service refcount | bun test with mocked lobby |
| IRC e2e | guest or Node TCP client → gateway → second Buzz peer |
| OSCAR e2e | Wine AIM 5.1 or XP VM on vnet; Mac AIM 4 on SheepShaver/Machines when available |
| UI | Playwright Settings screenshots → R2 upload |

Sandbox limitation: dual-peer Trystero + classic AIM GUI may need PR preview /
Eric’s machine for the final beat.

## Out of scope (v1)

- TOC1/TOC2, ICQ-first, file transfer, buddy icons, clearnet gateway,
  per-guest auth tokens, pubkey rendezvous, Chirp offline fallback.

## Commit style

Per-milestone commits; never `git add -A`. Prefer:

- `docs(buzz): IRC/OSCAR guest proxy design + plan`
- `feat(vnet): …`
- `feat(buzz): …`
