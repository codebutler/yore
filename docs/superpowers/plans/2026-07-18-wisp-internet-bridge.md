# Wisp Internet Bridge — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every emulated guest real internet access by adding a routed, NAT'd uplink **interface** — `wan0` — to the system-wide virtual network (`js/vnet/`). Off-LAN traffic is terminated in a userspace slirp and re-originated as **Wisp** streams over one WebSocket to a third-party Wisp gateway. We ship a Wisp **client only**; we operate no gateway.

**Architecture:** The existing lwIP LAN (`js/vnet/`, gateway `10.0.2.1/24`, DHCP + DNS + host services) is **unchanged**. We add one extra tap on the bridge at router IP `10.0.2.2`, hand every guest that tap as its default gateway (DHCP option 3), and run a JS terminator on the frames it receives: a TCP state machine + UDP conntrack that maps each guest flow to a Wisp `CONNECT`/`DATA` stream. The terminator and the Wisp v1 client are **ported from v86's BSD-2 code** (`fake_network.js` + `wisp_network.js`); UDP and a Wisp v2 handshake are added. Companion design spec: the "Wisp Internet Bridge — Design Spec" artifact (architecture diagram, protocol frames, license analysis).

```
guest ─frames─► lwIP bridge 10.0.2.1 ──(on-LAN)──► DHCP/DNS/9P:564//Ctl:1024   [UNCHANGED]
                      │ default route
                      ▼
                 wan0 tap 10.0.2.2  ──►  slirp terminator (TCP SM + UDP conntrack)  [BSD-2 port]
                                              │  each flow → Wisp CONNECT/DATA/CONTINUE/CLOSE
                                              ▼
                                        Wisp client ──WSS──► 3rd-party gateway ──► internet
                                        (demo default · Puter w/ login)
```

**Tech Stack:** vanilla ES-module / TypeScript pc app (no build step); ported BSD-2 JS from v86 (`copy/v86` `src/browser/fake_network.js`, `wisp_network.js`); the vendored `tcpip.js` LAN is untouched. `bun test` for the pure terminator + framing; Playwright for the control panel; a PR-preview deploy for real end-to-end egress (cannot run in the locked sandbox).

## Decisions locked (from spec Q&A — do not re-open)

- **Client only, no gateway of our own.** Providers: public demo servers (Mercury `wss://wisp.mercurywork.shop/`, Anura `wss://anura.pro/`) as the **default**, plus **Puter with account login**. No self-hosted server, no Cloudflare Worker.
- **UDP is in v1** (Phase 1) — QUIC and DNS-over-UDP work from the first shippable cut. DNS forwards over a Wisp UDP stream to `:53`.
- **Puter is a Phase-2 provider** and needs an auth path + the Wisp **v2** handshake (the ported v1 client doesn't cover it). Reach Puter via its login/token and our own BSD-2 client — **do not link the AGPL `puter.js` SDK** (spike: confirm a login yields a usable Wisp token/URL).
- **Wine / Executor usermode egress** is designed now, **built later** (fast-follow) — a winsock/BSD-socket → Wisp shim, no termination layer.
- **Off by default.** The bridge is opt-in in the TCP/IP control panel.

## Global Constraints

- **No copyleft code.** Port only v86's **BSD-2** `fake_network.js`/`wisp_network.js`. Do **not** vendor or link Mercury's `wisp-js`/`epoxy`/`Whisper` (AGPL/GPL) or `puter.js` (AGPL). Record provenance + attribution in `js/vnet/wan/PORT.md` (pattern: `vendor/tcpip/WASM-PATCH.md`).
- **No remote dependencies except the deliberate WSS uplink.** No CDN/`import()`; the only new egress is the user-enabled Wisp WebSocket (exempt from COEP `require-corp` — WebSockets aren't subresources). (`.claude/rules/vendoring.md`)
- **All new app code is TypeScript under `js/vnet/wan/`.** Strict-checked by the root `tsconfig.json`. Keep pure modules (terminator, codecs, framing) importable headless — no `WebSocket`/DOM at module load, so `bun test` can import them (the WS lives only in `wisp-client.ts`; tests inject a fake).
- **No cross-app imports.** `js/vnet/` is the shared service; `wan/` lives inside it. Consumers (machines/linux) are untouched — they already `addPort`.
- **UI primitives only** in the control panel — toolkit widgets / `dialog.js` / `createSelect`; theme tokens; `'VT323'` inherited font; shadow-root isolation (`.claude/rules/gui-apps.md`).
- **Stage files explicitly by path**; never `git add -A`/`-a`. Conventional messages (`feat(vnet):`). Commit per task.
- **Network IDs use "cb"**, not "codebutler".
- **Addressing (verbatim):** LAN `10.0.2.0/24`; gateway/DNS/9P//Ctl stay at `10.0.2.1`; **new** `wan0` router IP `10.0.2.2`, MAC `52:54:00:cb:00:03`; DHCP pool `10.0.2.100–200` unchanged; DHCP **router option → `10.0.2.2`**, DNS option stays `10.0.2.1`.

## Reference patterns (read before starting)

- **The code we port:** `copy/v86` `src/browser/fake_network.js` (`TCPConnection` state machine lines ~1061–1416, `handle_fake_tcp` ~253, `arp_whohas` ~1419, `GrowableRingbuffer` ~68, packet `parse_/write_*` codecs) and `src/browser/wisp_network.js` (251 lines — `WispNetworkAdapter`, `send_wisp_frame`, `process_incoming_wisp_frame`, `on_tcp_connection`). Saved copies under the session scratchpad; re-fetch from `master`.
- **vnet service:** `js/vnet/index.ts` (`enable`/`disable`, `createTap`/`createBridge`, tap pool, `addPort`), `js/vnet/config.ts` (`dhcpServeOptions`, CIDR), `js/vnet/tap-pool.ts` (persistent slot pumps), `js/vnet/services.ts` (host TCP listeners).
- **DHCP/DNS shape:** `@tcpip/dhcp` `serve(options)` and `@tcpip/dns` `serve({ request })` as used in `js/vnet/index.ts:217–226`.
- **Control panel:** `js/apps/settings-network/{view.ts,store.ts}` (the existing TCP/IP properties panel + `TOPIC_VNET_STATE`).
- **Vendoring/attribution note pattern:** `vendor/tcpip/WASM-PATCH.md`.
- **Time:** `js/time.js` `now()` (mockable) instead of `Date.now()` in testable code.

## Module layout (all new, under `js/vnet/wan/`)

| File | Role | Source | Headless-safe |
|---|---|---|---|
| `codecs.ts` | eth/ipv4/tcp/udp/arp/icmp parse+write, checksums, `GrowableRingbuffer` | port v86 | ✅ pure |
| `slirp.ts` | `TCPConnection` state machine, `handle_wan_frame`, ARP responder; drops v86's DHCP/DNS/NTP/echo | port v86 | ✅ pure |
| `udp.ts` | UDP conntrack table (flow key → Wisp UDP stream) + idle timeout | new | ✅ pure |
| `wisp-client.ts` | WebSocket transport, frame codec (CONNECT/DATA/CONTINUE/CLOSE), stream registry, congestion window, v1 now + v2 handshake hook | port v86 + new | ⚠️ WS only here |
| `providers.ts` | provider registry → `{ url, wispVersion, auth? }`; demo presets + Puter login | new | ⚠️ Puter login |
| `wan.ts` | the `wan0` interface: create uplink tap, wire slirp↔wisp, enable/disable, status | new | ⚠️ imports wisp-client |
| `config.ts` | wan endpoint/provider/enabled persistence | new | ✅ pure |
| `PORT.md` | provenance + BSD-2 attribution + what was trimmed/added | doc | — |
| `*.test.ts` | `codecs`, `slirp`, `udp`, `wisp-client` bun tests | new | ✅ |

`js/vnet/index.ts` gains: create the uplink tap in `enable()` when wan is configured (a **dedicated** tap outside the guest `POOL_SIZE`, so it never consumes a guest slot), pipe it into `wan.ts`; forward the DHCP router option; make the DNS `request` handler forward unknown names via `wan.ts`.

---

# PHASE 1 — Bridge: TCP + UDP against a demo gateway

Goal: a guest reaches the internet through a public demo Wisp server. TCP + UDP + DNS. No provider UI yet (hard-code a demo URL behind a flag).

- [x] **1.1 Port the packet codecs** → `codecs.ts`. Lift v86's `parse_eth/ipv4/tcp/udp/arp/icmp`, `write_*`, `calc_inet_checksum`, `GrowableRingbuffer`, `create_eth_encoder_buf`. Convert to TS with explicit types; no behavioral change. **Acceptance:** `codecs.test.ts` round-trips a hand-built TCP SYN and a UDP datagram (parse→write→parse is identity on the wire).
- [x] **1.2 Port the TCP terminator** → `slirp.ts`. Lift `TCPConnection` (full state machine), `handle_fake_tcp` → `handleWanFrame`, `arp_whohas`. **Drop** `handle_fake_dhcp/dns/ntp/udp_echo` (lwIP owns the LAN). The `ctx`/adapter contract: `{ receive(frame), routerMac, routerIp, mtu, onTcpConnect(conn, destIp, destPort), onUdpDatagram(dgram) }`. **Acceptance:** `slirp.test.ts` drives a full handshake with a fake ctx — SYN→SYN/ACK, ACK→ESTABLISHED, data in emits a `"data"` event + ACK out, FIN→teardown; a SYN to an unknown tuple RSTs.
- [x] **1.3 UDP conntrack** → `udp.ts`. On a guest UDP datagram to an off-LAN dest, key by `(srcIP,srcPort,dstIP,dstPort)`, open (or reuse) a Wisp UDP stream, relay both ways; expire idle flows. **Acceptance:** `udp.test.ts` — two datagrams on the same tuple reuse one stream; a reply routes back to the right guest port; idle flow is reaped.
- [x] **1.4 Wisp client (v1)** → `wisp-client.ts`. Port `WispNetworkAdapter`'s framing: `sendWispFrame` (CONNECT tcp **and udp** — v86 is TCP-only, add streamType `0x02`), `processIncomingWispFrame` (DATA/CONTINUE/CLOSE), stream-id registry, the congestion counter + `congested_buffer`, 10s reconnect. Transport = `WebSocket` (the only DOM dependency). **Acceptance:** `wisp-client.test.ts` — encode/decode each frame type byte-exact against the spec; a CONTINUE releases buffered DATA; a CLOSE frees the stream. Inject a fake socket.
- [x] **1.5 The `wan0` interface** → `wan.ts`. `enableWan(cfg)`: create the uplink tap stream, run `handleWanFrame` on its `readable`, write emitted frames to its `writable`; wire `onTcpConnect`/`onUdpDatagram` → wisp-client; `disableWan()` tears down (detach tap, close WS, drop conntrack). Expose `wanStatus()` (up, endpoint, flow count). **Acceptance:** unit test with a fake tap + fake wisp-client: a SYN frame in produces a CONNECT out; DATA out reaches the tap.
- [x] **1.6 Wire into vnet** → `js/vnet/index.ts` + `config.ts`. In `enable()`, if wan is configured, create the dedicated uplink tap (outside `POOL_SIZE`) and `enableWan`. Set DHCP **router option → `10.0.2.2`** (SPIKE 1). Replace the DNS NXDOMAIN branch with a forward through `wan.ts` (Wisp UDP to `:53`). **Acceptance:** with wan enabled, `getStatus()` shows the wan interface + endpoint; DNS for an unknown name issues a Wisp UDP CONNECT.
- [x] **1.7 Attribution** → `js/vnet/wan/PORT.md`. v86 source files + commit, BSD-2 license text, list of what was trimmed (DHCP/DNS/NTP/echo) and added (UDP, v2 hook). Keep the v86 copyright header in each ported file.
- [ ] **1.8 e2e (deploy).** _(pending — needs a PR-preview deploy; cannot run in the sandbox)_  Behind a temporary flag pointing at a demo server, boot the Linux (or v86) guest on a **PR-preview deploy** and confirm: DHCP lease with gateway `10.0.2.2`, `nslookup` resolves a real name, a TCP fetch and a QUIC/UDP fetch succeed. **Cannot run in the sandbox** — document the manual result in the PR.

**Phase-1 gates:** `bun run lint && bun run format:check && bun run typecheck && bun test` green; the four `*.test.ts` cover the state machine, UDP, and framing.

---

# PHASE 2 — Providers: demo presets + Puter login (+ Wisp v2)

- [ ] **2.1 Provider registry** → `providers.ts`. `{ id, label, resolve(): Promise<{ url, wispVersion, auth? }> }`. Built-ins: `demo-mercury`, `demo-anura` (v1/v2, no auth). Persist the chosen provider in `wan/config.ts`.
- [ ] **2.2 Wisp v2 handshake** in `wisp-client.ts`. Implement the v2 INFO/PROTOEXT handshake + password/key auth path (the v1 client currently ignores the upgrade). Negotiate v2 when the provider requests it, fall back to v1 for demos. **Acceptance:** `wisp-client.test.ts` v2 case — handshake completes against a fake v2 server; auth frame is well-formed.
- [ ] **2.3 Puter provider (SPIKE 2 → build).** Confirm a Puter **login yields a Wisp token/URL** usable by our client **without** `puter.js`. If yes: implement `resolve()` (login → token → `{ url, wispVersion:2, auth }`). If no: document the dependency and gate Puter behind it (do **not** silently vendor AGPL). **Acceptance:** on a deploy, connect through a real Puter account end-to-end.

**Phase-2 gates:** same four gates; the Puter path validated on a deploy (sandbox can't).

---

# PHASE 3 — Control panel

- [ ] **3.1 `wan0` adapter in `settings-network`.** Add the uplink as its own adapter row: on/off (default **off**), a provider picker (`createSelect`: demo presets + Puter), live status + flow count, driven off `TOPIC_VNET_STATE`. Toolkit widgets / shadow isolation only.
- [ ] **3.2 Screenshots.** Playwright before/after of the panel (adapter off → on), uploaded to R2 via `scripts/screenshot-upload.sh`, pasted into the PR body.

**Phase-3 gates:** four gates + visual verification per CLAUDE.md workflow.

---

# FAST-FOLLOW (designed, not built here)

- **Usermode socket → Wisp shim.** For Wine (winsock) and Executor (BSD sockets): map a guest `connect(host,port)` straight to a Wisp `CONNECT` — no termination, no NAT, reusing `wisp-client.ts` + `providers.ts`. Additive; no change to `js/vnet/`. Its own plan when scheduled.
- **Mini vMac / AppleTalk** — out of scope (needs a NIC model first).

---

# Testing strategy

- **bun (pure, headless):** codecs round-trip; TCP state machine (handshake, data, keep-alive, FIN/RST, active close); UDP conntrack (reuse, reply routing, reap); Wisp framing (byte-exact per type, congestion window, v1+v2 handshake). All with fake ctx / fake socket — no DOM.
- **Playwright:** the control-panel adapter (toggle, provider select, status). Locate toolkit widgets by real tag/class; pierce via `win.$root`.
- **Deploy e2e (manual, in PR):** real guest reaches the internet (TCP + UDP + DNS) through a demo server, then through Puter. The locked sandbox has no relays/sockets — this is the only place egress is provable; green CI does not prove it.

# Risks & spikes

1. **SPIKE 1 — DHCP router option.** Confirm `@tcpip/dhcp` `serve()` can advertise a **router (option 3) distinct from the server IP** (`10.0.2.2` router, `10.0.2.1` server/DNS). If not exposed, add it via a custom option or a `bun patch`. Blocks 1.6.
2. **SPIKE 2 — Puter auth without `puter.js`.** Whether a Puter login gives a Wisp token/URL our BSD-2 client can use. Determines Puter feasibility; must not pull in AGPL.
3. **Wisp v2 handshake fidelity** — get INFO/PROTOEXT/auth byte-right against a real v2 server (validate on deploy).
4. **Uplink tap vs guest pool** — the uplink must be a dedicated tap, not a `POOL_SIZE` guest slot; verify the persistent-pump path handles a host-owned port.
5. **MSS/MTU** — advertise guest-facing MSS `mtu - 40`; Wisp is a stream (no MTU) so no PMTU on the uplink.
6. **Gateway visibility** — the relay sees traffic; mitigated by guests' own end-to-end TLS (relay sees ciphertext). Demo servers may throttle — acceptable for an opt-in default; note in the panel.
7. **Reachability of internal hosts** — demo/Puter gateways block private IPs; note we don't add our own SSRF surface.

# Attribution

`js/vnet/wan/{codecs,slirp,wisp-client}.ts` are ported from `copy/v86` (`src/browser/fake_network.js`, `wisp_network.js`), **BSD-2-Clause, © the v86 contributors**. Retain the copyright header; document provenance and modifications in `js/vnet/wan/PORT.md`.

# Blog post

Per `.claude/rules/blog-posts.md`, write one post under `blog/` (the research arc: tcpip.js has no egress → Wisp is stream-level → the AGPL trap → porting v86's BSD-2 slirp) in the **same PR** as the code, before opening it. Invoke `session-blog-post`.

# Self-Review (against the spec)

Spec coverage: `wan0` interface + routing → §01/§06; all guest backends → §02 (v86/QEMU/TinyEMU/Linux via wan0; Wine/Executor fast-follow; Mini vMac out of scope); tcpip.js no-egress finding → §03 (SPIKE 1 for the DHCP router option); Wisp wire + UDP + v2 → §04 (1.4/2.2); license BSD-2-not-AGPL → §05 (Global Constraints + PORT.md); providers demos+Puter, UDP-in-v1, client-only → decisions (Phase 1/2); verification-on-deploy → testing. Every spec section maps to a task.

Placeholder scan: the two genuine unknowns (DHCP router option, Puter-auth-without-SDK) are explicit **SPIKE** tasks with fallbacks, not hidden TODOs. Everything else is a bounded port of read, permissively-licensed code.
