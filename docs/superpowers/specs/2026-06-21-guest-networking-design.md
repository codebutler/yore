# Guest networking — a self-contained virtual LAN for emulated guests

**Status:** design approved, ready for implementation planning
**Date:** 2026-06-21
**Spans two repos:** `pc` (host side) and `nix-wasm` (Linux guest side)
**Related:** [Machines VM app](./2026-06-21-machines-vm-app-design.md) (the v86 backend is a
future network participant), [Wayland phase1 virtio](./2026-06-18-wayland-phase1-virtio-design.md)
(the `virtio_wasm` transport + `virtio_wl` host/worker split this mirrors)

## Summary

Add networking to the emulated guests using a **standard virtio-net driver** in the
Linux-wasm guest, bridged on the host (browser/JS) side to a **self-contained virtual
network** built on [tcpip.js](https://github.com/chipmk/tcpip.js) (lwIP + WASM). The host
acts as the **default gateway**, running a **DHCP server** and **DNS server** on a virtual
L2 segment. Multiple guests — the Linux-wasm kernel guest now, v86 VMs soon — attach to the
**same LAN** and can reach each other and the gateway.

This is a **closed network**: no attempt to reach the outside world. The only nodes are the
host gateway (and any host-side TCP/UDP services it chooses to run) and the attached guests.

### First deliverable (v1)

The Linux guest boots, gets an IP via DHCP, and can `ping` the gateway; the host can `ping`
the guest; and a host-JS TCP service is reachable from the guest by name (proving DHCP + DNS
+ TCP end-to-end). **v1 is the Linux guest only.** v86 attach and PC-shell `ping` are
fast-follows (designed for, not built in v1).

## Goals / non-goals

**Goals**
- Standard `virtio-net` NIC in the Linux-wasm guest (stock upstream driver).
- A host-side virtual LAN where the host is gateway + DHCP + DNS, fully self-contained.
- A **multi-participant** design from day one: the host stack is an L2 **switch** (tcpip.js
  `BridgeInterface`) so the Linux guest, future v86 VMs, and host services all share one
  subnet and reach each other.
- A **control panel** app to enable/disable the stack and configure gateway IP, CIDR, DHCP
  pool, and DNS records.
- A clean shared service (`sdk/system/vnet/internal/`) consumed by the Linux app, the Machines app, and the
  control panel — so adding the v86 participant is purely additive.

**Non-goals (v1)**
- No outside-world connectivity (no NAT, no internet egress, no DoH).
- No v86 attach yet (designed for; the Machines v86 backend wires in as a fast-follow).
- No PC-shell (ash/WASI) networking yet (designed for; fast-follow).
- No general BSD-socket support in the WASI bridge.
- No IPv6, no multiple isolated networks/VLANs (one LAN).

## Key facts established during brainstorming (grounded against tcpip.js source)

1. **tcpip.js is one lwIP node** exposing `createStack()`, then interfaces via
   `stack.interfaces.createTap() / createBridge() / createLoopback()` and transports
   `stack.tcp.{listen,connect}`, `stack.udp.open()`, `stack.ping.createSession()`.
2. **Tap interfaces are WHATWG duplex frame streams.** `TapInterface` exposes
   `readable: ReadableStream<Uint8Array>` and `writable: WritableStream<Uint8Array>` of raw
   ethernet frames.
3. **A bridge switches between tap ports.** `stack.interfaces.createBridge({ ports:[tapA,
   tapB,…], mac, ip })` forwards frames between ports; the **gateway IP lives on the bridge**.
   This is how multiple guests share one L2 segment and reach each other.
4. **DHCP server exists** — `@tcpip/dhcp`:
   `const dhcp = await createDhcp(stack.udp); await dhcp.serve({ leaseRange:{start,end},
   serverIdentifier, netmask, router, dnsServers, leaseDuration })`; `server.leases` lists
   active leases. (My initial read that DHCP was absent was wrong — it is a real server.)
5. **DNS server exists** — `@tcpip/dns` `serve()` resolves records on the virtual stack.
6. **ICMP both directions** — lwIP auto-replies to incoming echoes (guest→gateway ping just
   works); `stack.ping.createSession()` initiates echoes from JS (host→guest ping).
7. **v86's network adapter is the identical seam.** `@tcpip/v86` `createV86NetworkStream(emulator)`
   returns `{ readable, writable }` ethernet-frame streams, used exactly like a tap:
   `vmNic.readable.pipeTo(tap.writable); tap.readable.pipeTo(vmNic.writable)`.

The consequence: **every guest NIC reduces to a `{ readable, writable }` ethernet-frame
duplex stream piped to a bridge tap port.** Our virtio-net host model produces the same
shape v86 already does.

## Architecture

```
   Linux guest (kernel IP stack)        v86 VM (fast-follow; Machines app)
        │  virtio-net (TX/RX vrings)          │  v86 NIC
        ▼                                     ▼
   net-device.js  ── {readable,writable} ─┐   createV86NetworkStream(emulator)
   (nix-wasm runtime; generic)            │        │  {readable,writable}
                                          ▼        ▼
                               sdk/system/vnet/internal/  addPort(stream) → tcpip.js tap port
                                          └──────┬──────┘
                                     createBridge({ ports, ip:'10.0.2.1/24' })   ← gateway, one LAN
                                                 ├─ DHCP   (@tcpip/dhcp  serve)
                                                 ├─ DNS    (@tcpip/dns   serve)
                                                 ├─ ICMP / ARP / routing (lwIP built-in)
                                                 └─ host TCP/UDP services (tcp.listen / udp.open)
```

### Repo split & the seam

- **nix-wasm** owns the guest-visible NIC and the generic host transport:
  - kernel: virtio-net device registered in the `virtio_wasm` transport + stock `virtio_net.c`.
  - `runtime/virtio/net-device.js`: the host device model. It bridges the TX/RX vrings to a
    **WHATWG `{ readable, writable }`** ethernet-frame stream. It knows **nothing** about
    tcpip.js — same separation as `wl-device.js`, which delegates to a pc-provided bridge.
  - This `runtime/` is synced verbatim into pc's `vendor/linux-wasm/runtime/`.
- **pc** owns the IP-layer network and all UI:
  - `sdk/system/vnet/internal/`: the virtual-network service (stack + bridge + DHCP + DNS + `addPort`).
  - `apps/settings-network/`: the control panel.
  - vendored `tcpip` + `@tcpip/dhcp` + `@tcpip/dns` + `@tcpip/v86`.
  - the Linux app wires its guest's `net-device` stream into `vnet.addPort(...)`.

**The seam is the ethernet-frame duplex stream.** Anything that can produce/consume frames
as `{ readable, writable }` (our net-device, v86's adapter) attaches with one `addPort` call.

## Guest side (nix-wasm)

### Kernel
- **Transport patch** (`patches/kernel/0013-wasm-virtio-wasm-transport.patch`): register a
  new device `VW_DEV_NET = 2` advertising `VIRTIO_ID_NET (1)`, IRQ `VIRTIO_WASM_IRQ_BASE + 2`
  (= 10). Two virtqueues (RX=0, TX=1); negotiates **no** `VIRTIO_F_ACCESS_PLATFORM` (no-DMA
  path, same as the existing devices).
- **Config** (`kernel.nix`):
  - `CONFIG_VIRTIO_NET` — **stock upstream driver** (decision: stock; the existing
    `virtio_ring` already runs the no-DMA path for `virtio_wl`, so stock should work on
    `wasm32_nommu`. Fallback if NAPI/multiqueue assumptions bite: a minimal custom
    `virtio_net_wasm.c` following the `virtio_wl` pattern).
  - `CONFIG_INET` (IP + ICMP), `CONFIG_PACKET` (busybox `udhcpc` needs `AF_PACKET`).
- **Guest userspace**: enable busybox `udhcpc` + ship a minimal `udhcpc` default.script
  (applies the IP/route/`resolv.conf` from the lease). `ping` comes from busybox.

### Host device model — `runtime/virtio/net-device.js`
Subclass `VirtioWasmDevice`, following the **`virtio_wl` host/worker split**:
- **Worker half** (in `kernel-worker.js`): services the vrings. On TX kick, walk the OUT
  vring, strip the 12-byte virtio-net header, emit the ethernet frame outward; on RX, write
  host-supplied frames into the IN vring (prepend the virtio-net header) and raise the IRQ.
- **Main-thread half** (in `kernel-host.js`, mirroring `WlDevice`): exposes the public
  `{ readable, writable }` stream, ferries TX frames worker→main, and injects RX frames
  main→worker with the **shared-memory idle-wake IRQ** (`raiseHostWlIrq` pattern — OR the irq
  bit into `raised_irqs[0]` + `Atomics.notify`) so a parked guest wakes for inbound packets.
- Advertise `VIRTIO_NET_F_MAC` (stable MAC) + `VIRTIO_NET_F_STATUS` (link up/down — drives
  the control panel's enable/disable as a real carrier signal).
- Device instantiation in `kernel-worker.js` (`get_virtio_device`): add the `VW_DEV_NET`
  branch alongside `WlDevice` / `EchoDevice`.

### Self-test — `runtime/demo/node/net-spike.mjs`
Brings tcpip.js in as a **dev-only test peer** (node harness only, not shipped), static-IPs
the guest, asserts guest↔stack ICMP echo and a TCP round-trip over the tap. Validates the
virtio-net plumbing inside nix-wasm CI with **no dependency on pc**.

## Host side (pc)

### Vendoring
Add `tcpip`, `@tcpip/dhcp`, `@tcpip/dns`, `@tcpip/v86` via the bun-bundle pattern
(`.claude/rules/vendoring.md`) → `vendor/tcpip/` (+ sibling dirs as the bundler lays them
out). Re-sync `vendor/linux-wasm/runtime/` from nix-wasm to pick up `net-device.js` and the
`kernel-worker`/`kernel-host` wiring. **No CDN imports** (lwIP wasm is bundled locally; it
runs fine under COOP/COEP isolation since it's same-origin).

### `sdk/system/vnet/internal/` — the virtual-network service
The single owner of the tcpip.js stack. Consumed by the Linux app, the Machines v86 backend
(later), and the control panel. **No cross-app imports** — this is the hoisted shared service.

- `sdk/system/vnet.js`:
  - `enable()` / `disable()` / `isEnabled()` — lazily `createStack()`, create the bridge with
    the gateway IP, start DHCP + DNS; teardown removes interfaces and stops the servers.
  - `addPort(duplexStream) → { detach() }` — `stack.interfaces.createTap()`, pipe
    `stream.readable → tap.writable` and `tap.readable → stream.writable`, add the tap to the
    bridge `ports`. Returns a handle that detaches/removes the port on guest teardown.
  - `getStatus()` — `{ enabled, gateway, cidr, leases:[{mac,ip,hostname}], ports:[…],
    counters }` for the control panel (DHCP leases via `dhcpServer.leases`).
  - `ping(ip, opts)` — wraps `stack.ping.createSession()` (used by host→guest ping and, later,
    the PC-shell `ping` command).
  - config get/set (persisted; see below); changing config while enabled restarts the
    affected servers.
- `sdk/system/vnet/internal/config.js`: **pure** config defaults + validation (bun-testable, no DOM/IDB at
  module load): CIDR parse/validate, gateway-in-subnet check, DHCP pool within subnet & not
  colliding with the gateway, DNS record shape. Defaults: subnet `10.0.2.0/24`, gateway
  `10.0.2.1`, DHCP pool `10.0.2.100–10.0.2.200`, DNS `10.0.2.1`, one default DNS record for
  the gateway name. Config persisted in a small IndexedDB store (or `yore.*` settings record);
  the pure half stays separable.

### Linux app wiring (`apps/linux/` + `sdk/lib/linux/internal/`)
When the kernel service boots (or when vnet is enabled), grab the guest's `net-device`
`{ readable, writable }` stream from the runtime and call `vnet.addPort(stream)`; detach on
kernel shutdown. The Linux guest's NIC carrier follows `vnet.isEnabled()` via
`VIRTIO_NET_F_STATUS`.

## Control panel (pc) — `apps/settings-network/`

New windowed app (singleton utility window; pattern = `apps/settings-sharing/`). Isolated
shadow root, `styles:[importCss(...)]`, all chrome via the OS components.

- **Enable/disable** toggle — starts/stops the stack + DHCP + DNS and sets guest link
  carrier.
- **Gateway IP + CIDR** (default `10.0.2.1/24`).
- **DHCP pool** start/end (default `.100–.200`).
- **DNS static records** (default: gateway name → gateway IP; room to name host services).
- **Live status**: link/enabled state, attached ports (Linux, v86, …), each guest's leased
  IP + hostname, TX/RX packet counters.
- Inputs validated through `sdk/system/vnet/internal/config.js`; invalid config is rejected with an inline
  message (no native `alert`). Use `yore-toolbar`, `yore-statusbar`, `yore-table` (or bespoke rows)
  for the lease list, `yore-select` where needed — never browser-native chrome.
- Manifest: `kind:"app"`, `category` "system", a network glyph (reuse an existing `px-` icon
  or draw one in `img/icons/yore/` and register it).

## Phasing

1. **nix-wasm — guest NIC + self-test.** Kernel transport `VW_DEV_NET` + stock `virtio_net` +
   `CONFIG_INET`/`CONFIG_PACKET` + busybox `udhcpc`; `runtime/virtio/net-device.js`
   ({readable,writable} + host/worker split); `net-spike.mjs` proving guest↔tcpip.js ping +
   TCP with a static IP. **The hard, risky part, proven in isolation first.**
2. **pc — virtual switch + stack.** Vendor tcpip.js (+ dhcp/dns/v86); re-sync runtime;
   `sdk/system/vnet/internal/` (stack + bridge + DHCP + DNS + `addPort` + `ping` + config); wire the Linux
   guest in → real desktop shows DHCP lease + guest↔gateway ping + a host TCP service reached
   from the guest by name.
3. **pc — control panel.** `apps/settings-network/` over `sdk/system/vnet/internal/`.
4. **Fast-follows (out of v1, designed for):**
   - **v86 attach:** in the Machines v86 backend (`apps/machines/backends/v86.js`), when
     vnet is enabled, `vnet.addPort(createV86NetworkStream(emulator))` on boot; detach on
     power-off. The Machines manager shell is untouched.
   - **PC-shell ping:** add `ping` as a host-bridged shell command (like the grep/sed/awk
     applets) calling `vnet.ping(...)`. No WASI socket work. (Full BSD sockets in the WASI
     bridge remains a separate, larger future effort.)

## Testing

- **`bun test` (pure leaf logic):** `sdk/system/vnet/internal/config.js` — CIDR parse/validate,
  gateway-in-subnet, DHCP-pool-within-subnet/no-gateway-collision, DNS record shape, default
  config. (Must import with no `indexedDB`/DOM at module load.)
- **nix-wasm node harness:** `net-spike.mjs` — guest↔tcpip.js ICMP + TCP over the tap
  (static IP), virtio-net plumbing only.
- **Playwright (pc, sandbox):** launch `settings-network`, toggle enable, edit config + see
  validation, screenshot before/after per the screenshot convention. The full guest-boot +
  DHCP path needs the kernel; exercise what the sandbox allows and capture the control panel.
- **PR preview / local browser:** real Linux-guest boot → `udhcpc` lease → `ping 10.0.2.1`
  and host→guest `ping`, plus a guest `wget`/curl-equivalent against a host `tcp.listen`
  service resolved by DNS. (The end-to-end path the sandbox can't fully reach.)

## Open items to settle during implementation
- Stock `virtio_net.c` viability on `wasm32_nommu` no-DMA — confirm in phase 1; fall back to a
  minimal custom driver only if it fails.
- Worker↔main frame transport for `net-device` (postMessage vs a SAB ring) — start with the
  `wl-device` mechanism (postMessage TX + shared-memory idle-wake RX); revisit if throughput
  matters.
- Exact vendored package/dir layout the bun bundler produces for the `@tcpip/*` scope.
- The `settings-network` icon (reuse vs. draw in `img/icons/yore/`).
- Where vnet config persists (dedicated IDB store vs. an existing settings record).
- MAC assignment scheme per port (stable per guest so DHCP leases are stable across reloads).
