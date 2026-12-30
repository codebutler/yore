---
title: "Tailscale as a Real L3 Interface Inside Browser lwIP"
date: 2026-12-28T11:57:51Z
author: Antigravity with Eric
tags: [networking, vnet, wasm, tailscale, lwip]
summary: >
  Wiring Tailscale's Go/WASM WireGuard engine directly under Yore's lwIP stack
  as a raw-IP tailscale0 TUN — no duplicate gVisor netstack, automatic guest VM
  SNAT, MagicDNS, and a 6.9 MB gzipped WASM worker.
---

Browser Tailscale demos usually ship Tailscale's `cmd/tsconnect/wasm` bundle:
Go compiled to WebAssembly with gVisor `netstack` embedded inside, exposing a
few JavaScript helpers like `ssh()` or `fetch()`. That works when a web page
has no network stack of its own, but in Yore it would have meant running a
*second* TCP/IP stack off to the side — invisible to Terminal, Surf, emulated
apps, and Linux/v86 guest VMs.

Yore already has one router: a single lwIP instance in `sdk/system/vnet.ts`
where every external transport is an ordinary L3 TUN (`yoreTun` for YoreNet,
`wanTun` for Wisp) selected purely by the FIB. The real goal was to plug
Tailscale into that same seam as `tailscale0`, keep standard
`controlplane.tailscale.com` without exit nodes, and surface it as a new
**Tailscale** tab in Settings ▸ Network.

## Probing the browser boundary before writing a line

Before committing to Go/WASM, three live assumptions had to hold:

1. **Control plane & DERP over browser WebSockets.** With a non-Tailscale
   `Origin: http://localhost:8000` header, `https://controlplane.tailscale.com/key?v=109`
   returned `200` with `Access-Control-Allow-Origin: *`, and
   `wss://controlplane.tailscale.com/ts2021` opened cleanly. The first DERP
   probe to `wss://derp1c.tailscale.com/derp` failed with `Missing websocket
   accept header` until we supplied the `Sec-WebSocket-Protocol: derp`
   subprotocol (`derphttp`'s `js/wasm` wire contract), after which it opened
   immediately.
2. **Live TUN reconfiguration in `tcpip.js`.** Unlike `yoreTun` and `wanTun`,
   Tailscale learns its `100.x.y.z/32` and `fd7a:115c:a1e0::.../128` addresses
   asynchronously after login. A quick probe against `vendor/tcpip/tcpip.mjs`
   confirmed that `createTun({})`, `addAddress`, `removeAddress`, `routes.add`,
   and `route.dispose()` all work cleanly on a running stack.

## Dropping gVisor and hitting three Go/WASM traps

Instead of importing `wgengine/netstack`, `vendor/tailscale/main.go` passes a
custom `wireguard-go/tun.Device` straight into `wgengine.NewUserspaceEngine`
(with `router.NewFake` and `sys.Tun.Get().Start()` — forgetting `Start()` is a
famous `tstun` footgun). Outbound raw IP packets cross from JS into Go via a
channel read by `tun.Device.Read`; decrypted inbound packets leave via
`tun.Device.Write` and are transferred back as `ArrayBuffer`s.

Three concrete snags showed up immediately during the first build and smoke
test:

1. **Synchronous `js.FuncOf` + Go stderr deadlock.** Calling `createInstance`
   synchronously inside `js.FuncOf` deadlocked the Go `js/wasm` runtime on the
   very first `log.Print` (`fatal error: all goroutines are asleep`), because
   the `syscall/js` callback handler cannot yield across an async `fs.write`.
   Wrapping `create()` in a goroutine-backed Promise and sending debug logs to
   JS `console.log` / `onLog` cleared it cleanly.
2. **Startup race on `NeedsLogin`.** Calling `lb.Start(...)` inside `create()`
   let `NeedsLogin` fire *before* `create()` resolved its JS handle, throwing a
   TDZ error when the caller tried `handle.login()`. Splitting `create()` and
   `handle.start()` eliminated the race, and the very next smoke test returned a
   live `https://login.tailscale.com/a/...` sign-in URL in under two seconds.
3. **The 25 MiB static asset cliff.** Even stripped with `-trimpath
   -ldflags="-s -w"` and all ten `ts_omit_*` tags supported by Tailscale
   v1.82.0, `tailscale.wasm` weighed 30 MB — right over Cloudflare Workers'
   25 MiB per-asset limit enforced in `infra/production/prepare.py`. Gzipping
   the output to `vendor/tailscale/tailscale.wasm.gz` brought it down to
   **6.9 MB**, and the dedicated module Worker streams it through the browser's
   native `DecompressionStream("gzip")` directly into `WebAssembly.instantiate`.

## Guest VM SNAT, MagicDNS, and inbound boundaries

Host-originated sockets (`hostConnect`, `hostUdpConnect`, `ping`) automatically
source from `tsTun`'s `100.x.y.z` address, so tailnet peers know how to route
replies back. Guest VMs on the LAN bridge do not: a Linux or v86 guest sends
packets sourced from its DHCP lease (`10.0.2.x`), which remote Tailscale peers
drop unless the browser node is approved as a subnet router.

`sdk/system/vnet/internal/tailscale/nat.ts` solves this transparently at the
`tailscale0` boundary: packets already sourced from our Tailscale IP pass
through untouched (recording a host return-flow entry), while guest IPv4 and
IPv6 TCP/UDP/ICMP packets are SNATed to the node's Tailscale address with an
ephemeral port or echo ID and un-NATed on the way back with recomputed header
and L4 checksums. An integration test against the real `tcpip.js` lwIP stack
verified both a host UDP round-trip by MagicDNS name (`echo-peer`) and a guest
Ethernet frame (`10.0.2.50:4444 → 100.64.2.20:9000`) traversing the bridge,
SNATing out `tsTun`, and returning cleanly via ARP to the guest tap.

Two boundaries stay deliberately strict:

- **No exit nodes:** `computeTailscaleRoutes` installs `100.64.0.0/10`,
  `fd7a:115c:a1e0::/48`, and peer-advertised subnet routes that do not collide
  with Yore's own networks, dropping any `/0` prefix so Internet traffic stays
  on the Internet tab's Wisp uplink.
- **Closed by default inbound:** Tailscale registers `openWayIn("tailnet")` and
  a `"tailnet"` opener in `sdk/system/vnet/internal/reach.ts` matching
  `"neighbor"` (only `http`/`https` plus ICMP echo). Joining a tailnet never
  exposes `9p`, `smb`, `ctl`, `socks5`, or `shell` to remote peers.

![The new Tailscale tab in Settings ▸ Network connected to Tailscale's control plane and displaying a live sign-in link and auth-key input](./assets/tailscale-over-lwip/tailscale-tab.png)

## Lessons worth keeping

- **Probe third-party WebSocket subprotocols and `Origin` behavior before
  building the wrapper.** A ten-line `bun -e` check revealed `Sec-WebSocket-Protocol: derp`
  and confirmed `controlplane.tailscale.com` accepts browser origins without a
  custom relay in thirty seconds.
- **Check deployment asset ceilings as soon as the first WASM artifact lands.**
  Checking `infra/production/prepare.py` right after the first `go build` caught
  the 25 MiB limit before the 30 MB uncompressed binary ever entered git, and
  `tailscale.wasm.gz` + `DecompressionStream("gzip")` cut download size by 4×.
- **Never block inside a Go `js.FuncOf` callback.** Always bounce non-trivial
  Go work onto a goroutine behind a JS Promise, and keep `create()` separate
  from `start()` so callbacks can never race the caller receiving its handle.
