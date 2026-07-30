# Guest Networking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the emulated guests a self-contained virtual LAN — a standard virtio-net NIC in the Linux-wasm guest, bridged on the host to a tcpip.js network where the host is gateway + DHCP + DNS, with a control panel to manage it.

**Architecture:** Every guest NIC reduces to a WHATWG `{ readable, writable }` ethernet-frame duplex stream. In **nix-wasm**, a new `virtio_wasm` device (`VW_DEV_NET`) drives stock `virtio_net.c`; its host model `net-device.js` exposes that frame stream (worker services the vrings; the main thread injects RX with the shared-memory idle-wake IRQ, mirroring `wl-device.js`). In **pc**, `js/vnet/` owns a tcpip.js stack with an L2 **bridge** (the gateway IP + DHCP + DNS live on the bridge); guests attach via `vnet.addPort(stream)`. The same seam lets v86 attach later with `createV86NetworkStream(emulator)`.

**Tech Stack:** Linux kernel (wasm32-nommu, custom `virtio_wasm` transport) + Nix build; vendored `tcpip.js` (lwIP+WASM: `tcpip`, `@tcpip/dhcp`, `@tcpip/dns`, `@tcpip/v86`); vanilla ES-module pc app; `bun test` for pure logic, the node kernel harness for guest plumbing, Playwright for UI.

## Global Constraints

- **Two repos.** Phase 1 tasks run in `~/Code/nix-wasm` (master branch; build via Nix/local loop). Phases 2–3 run in `~/Code/pc` (branch `guest-networking`, already created). Every task below is tagged `[nix-wasm]` or `[pc]`.
- **No remote dependencies in pc.** Everything third-party is vendored under `vendor/`; no CDN/`import()` from `unpkg`/`jsdelivr`/`esm.sh`. Required for COOP/COEP isolation. (`.claude/rules/vendoring.md`)
- **No cross-app imports in pc.** Shared code is hoisted; `js/vnet/` is the shared network service consumed by the Linux app, the Machines app, and the control panel.
- **UI primitives only** — `yore-toolbar`/`yore-statusbar`/`yore-table`/`yore-select`/`dialog.js`/`tooltip.js`/`paintGlyph`; never browser-native `alert`/`title=`/`<select>`. Theme tokens for color, `var(--cursor-*)` for cursors, `'VT323'` inherited font. (CLAUDE.md "UI primitives")
- **App isolation** — control panel renders in a shadow root: `mountWindow({ styles:[importCss(...)], setup(win, root){…} })`, body queried via `root`, never `win.querySelector`.
- **Staging** — stage files explicitly by path; never `git add -A`/`-a`. Conventional messages (`feat(vnet):`, `feat(linux):`). Commit per task.
- **Network IDs use "cb"**, not "codebutler".
- **Defaults (verbatim):** subnet `10.0.2.0/24`, gateway/`router`/`serverIdentifier`/`dnsServers` = `10.0.2.1`, `netmask` `255.255.255.0`, DHCP `leaseRange` `{ start: '10.0.2.100', end: '10.0.2.200' }`, guest MAC `52:54:00:cb:00:02`, gateway-bridge MAC `52:54:00:cb:00:01`.
- **net-device.js stays generic** — it must not import or reference tcpip.js or any pc module. The tcpip.js wiring lives only in pc's `js/vnet/`.

## Reference patterns (read before starting)

- Host device base class: `nix-wasm/runtime/virtio/device.js` (`VirtioWasmDevice`: `setupQueue`/`vring`/`raiseIrq`/`onNotify`/`getFeatures`/`configRead`).
- Simplest device: `nix-wasm/runtime/virtio/echo-device.js` (queue-service loop shape).
- Vring API: `nix-wasm/runtime/virtio/vring.js` (`next`/`readOut`/`writeIn`/`inCapacity`/`pushUsed`).
- Idle-wake RX inject: `nix-wasm/runtime/kernel-host.js:98-145,439-455` (`raiseHostWlIrq`, `hostWl()`, `injectIn`).
- Device instantiation: `nix-wasm/runtime/kernel-worker.js:225-300` (`get_virtio_device`) + `:557-578` (env imports).
- Kernel device registry: `nix-wasm/patches/kernel/0013-wasm-virtio-wasm-transport.patch:418-440`.
- Kernel config: `nix-wasm/kernel.nix:132-154`.
- Local build loop: memory `linux-wasm-local-builds` (`LW_WORK=/home/vbvntv/lwbuild`).
- pc vendoring: `pc/vendor/build.sh` + an existing `build.json` (e.g. `pc/vendor/trystero/`).
- pc settings app: `pc/js/apps/settings-sharing/` (singleton utility window).
- pc window mount contract: `pc/js/app-mount.js` (top-of-file manifest docs).

---

# PHASE 1 — nix-wasm: virtio-net guest NIC + node self-test

Outcome: the Linux-wasm guest has a `virtio_net` `eth0`; with a **static IP** it can ping a tcpip.js peer and complete a TCP round-trip, proven by a node harness test. No DHCP yet (Phase 2). This is the risky part, proven in isolation.

### Task 1.1: `[nix-wasm]` Register the `VW_DEV_NET` virtio device in the transport

**Files:**
- Modify: `patches/kernel/0013-wasm-virtio-wasm-transport.patch` (the device-registry enum + `virtio_wasm_transport_init`, around patch lines 418-440; and ensure `VIRTIO_ID_NET` is known — it is `1`, defined in upstream `virtio_ids.h`, no add needed).

**Interfaces:**
- Produces: a third virtio_wasm device at host index `VW_DEV_NET` (value `2` when echo is enabled, else `1`) advertising `VIRTIO_ID_NET (1)`, IRQ `VIRTIO_WASM_IRQ_BASE + dev_index`. The host index is what pc's `kernel-worker.js` keys on.

- [ ] **Step 1: Edit the device-registry enum** so the patch adds `VW_DEV_NET`. In the `enum { VW_DEV_WL = 0, … VW_DEV_COUNT };` block, add `VW_DEV_NET` after the echo entry and **outside** the `#ifdef CONFIG_VIRTIO_WASM_ECHO` so its index is stable whether or not echo is built:

```c
enum {
	VW_DEV_WL = 0,		/* virtio_wl: /dev/wl0 */
#ifdef CONFIG_VIRTIO_WASM_ECHO
	VW_DEV_ECHO,		/* echo self-test */
#endif
#ifdef CONFIG_VIRTIO_NET
	VW_DEV_NET,		/* virtio-net NIC (stock drivers/net/virtio_net.c) */
#endif
	VW_DEV_COUNT,
};
```

- [ ] **Step 2: Register the device** in `virtio_wasm_transport_init`, after the echo block:

```c
#ifdef CONFIG_VIRTIO_NET
	vw = virtio_wasm_register(VW_DEV_NET, VIRTIO_ID_NET);
	if (IS_ERR(vw))
		return PTR_ERR(vw);
#endif
```

- [ ] **Step 3: Note the index instability for pc.** Echo is currently enabled (`CONFIG_VIRTIO_WASM_ECHO`), so `VW_DEV_NET == 2`. Add a patch comment recording this, since pc's `kernel-worker.js` hardcodes the index:

```c
/* Host index order (must match runtime/kernel-worker.js get_virtio_device):
 *   0 = VW_DEV_WL, 1 = VW_DEV_ECHO (if built), 2 = VW_DEV_NET (if built). */
```

- [ ] **Step 4: Commit**

```bash
cd ~/Code/nix-wasm
git add patches/kernel/0013-wasm-virtio-wasm-transport.patch
git commit -m "feat(virtio): register VW_DEV_NET device (VIRTIO_ID_NET) in wasm transport"
```

### Task 1.2: `[nix-wasm]` Enable virtio-net + IP networking in the kernel config

**Files:**
- Modify: `kernel.nix:141-142` (the `--enable CONFIG_VIRTIO*` line region).

**Interfaces:**
- Produces: a kernel built with `CONFIG_VIRTIO_NET`, `CONFIG_INET`, `CONFIG_PACKET`. (`CONFIG_NET` is already enabled at line 132.)

- [ ] **Step 1: Add the config flags.** Append to the virtio enable block (line 141-142 area):

```nix
      --enable CONFIG_VIRTIO --enable CONFIG_VIRTIO_MENU --enable CONFIG_VIRTIO_WASM \
      --enable CONFIG_VIRTIO_WASM_ECHO --enable CONFIG_VIRTIO_WL \
      --enable CONFIG_VIRTIO_NET \
      --enable CONFIG_INET --enable CONFIG_PACKET \
```

Rationale per flag: `CONFIG_VIRTIO_NET` = stock driver; `CONFIG_INET` = IPv4 + ICMP (ping); `CONFIG_PACKET` = `AF_PACKET` raw sockets (busybox `udhcpc`/`ping` use them).

- [ ] **Step 2: Build the kernel** via the local loop (faster than CI; see memory `linux-wasm-local-builds`):

```bash
cd ~/Code/nix-wasm
LW_WORK=/home/vbvntv/lwbuild ./build.sh kernel
```

Expected: build completes; `vmlinux.wasm` produced. If `wasm-ld` errors on a new virtio_net symbol, capture the undefined symbol — that signals a driver dependency to enable (e.g. `CONFIG_NET_CORE`), add it, rebuild.

- [ ] **Step 3: Confirm the driver is in the image.** Grep the built config:

```bash
grep -E "CONFIG_VIRTIO_NET|CONFIG_INET|CONFIG_PACKET" /home/vbvntv/lwbuild/**/.config 2>/dev/null || true
```

Expected: all three `=y`.

- [ ] **Step 4: Commit**

```bash
git add kernel.nix
git commit -m "feat(kernel): enable CONFIG_VIRTIO_NET + INET + PACKET for guest networking"
```

### Task 1.3: `[nix-wasm]` SPIKE — confirm stock `virtio_net` probes on wasm32-nommo no-DMA

**Files:** none (investigation; produces a decision + a boot-log artifact).

**Why a spike:** stock `virtio_net.c` assumes features the no-DMA `virtio_wasm` transport may not offer (it withholds `VIRTIO_F_ACCESS_PLATFORM`; uses split rings at identity offsets). NAPI/multiqueue/`VIRTIO_NET_F_MQ` negotiation could fault. The spec lists this as the gating unknown. Resolve it before building the host model.

**Acceptance criteria (one must hold):**
- **PASS:** boot log shows `virtio_net virtio2 eth0:` registering and an `eth0` interface appears (`ip link` lists it). → proceed with stock driver.
- **FAIL:** probe oops / feature-negotiation hang / no `eth0`. → fall back: write a minimal `drivers/net/virtio_wasm_net.c` modeled on `virtio_wl`, add `0017-wasm-virtio-net-minimal.patch`, register it instead. (Document the failure mode in the patch header.)

- [ ] **Step 1: Boot the busybox-only guest** (no host net-device yet — we only want to see the driver probe):

```bash
cd ~/Code/nix-wasm
LINUX_WASM_ARTIFACTS=/home/vbvntv/lwbuild/<artifacts> node -e '
import("./runtime/demo/node/boot-node.mjs").then(async ({bootNode}) => {
  const s = await bootNode({ nix:false });
  await s.waitForPrompt(45000);
  s.send("ip link\n"); await new Promise(r=>setTimeout(r,1500));
  console.log(s.snapshot());
  s.kill();
});'
```

Expected (PASS): `eth0` present; kernel log mentions `virtio_net`. Note: with no host model wired, `wasm_virtio_get_features(2)` returns 0n (the default device map has no dev 2 yet) — the driver should still create `eth0` with link down, which is enough to confirm probe.

- [ ] **Step 2: Record the verdict** in a scratch note `docs/2026-06-21-virtio-net-spike.md`: PASS/FAIL, the relevant log lines, and which path (stock vs minimal) the rest of Phase 1 takes.

- [ ] **Step 3: Commit the note**

```bash
git add docs/2026-06-21-virtio-net-spike.md
git commit -m "docs(virtio): record virtio_net probe spike verdict"
```

> Tasks 1.4-1.6 below assume the **stock** path. If the spike chose the minimal driver, the host-model tasks (1.4-1.5) are unchanged (the vring/frame contract is identical); only the guest-side feature bits in 1.4 Step "getFeatures" may shrink.

### Task 1.4: `[nix-wasm]` `net-device.js` host model — TDD against a synthetic vring

**Files:**
- Create: `runtime/virtio/net-device.js`
- Create: `runtime/virtio/net-device.test.js`

**Interfaces:**
- Consumes: `VirtioWasmDevice` from `./device.js`; `Vring` semantics from `./vring.js`; `SharedQueues`/`makeSharedQueues` from `./shared-queues.js`.
- Produces:
  - `class NetDevice extends VirtioWasmDevice` with queues RX=0, TX=1.
  - `getFeatures(): bigint` advertising `VIRTIO_NET_F_MAC (1<<5)` + `VIRTIO_NET_F_STATUS (1<<16)`.
  - `configRead(offset, bytes)` returning the 6-byte MAC at offset 0 and a 2-byte `status` (link up=1) at offset 6.
  - `onNotify(q)`: on TX (q=1), strip the 10-byte legacy / 12-byte modern virtio-net header, hand each ethernet frame to `this._onFrame(frame)`, push the descriptor used. On RX (q=0) does nothing (host pushes RX via `pushRx`).
  - `setFrameSink(fn: (frame: Uint8Array) => void)` — register the egress callback.
  - `pushRx(frame: Uint8Array): boolean` — prepend a zeroed virtio-net header, write into the next RX descriptor chain, push used, `raiseIrq()`. Returns false (frame dropped) if no RX buffer is available.
  - `setLinkUp(up: boolean)` — set the status bit (config space) for `VIRTIO_NET_F_STATUS`.
  - const `VIRTIO_NET_HDR_LEN = 12`.

- [ ] **Step 1: Write the failing test** `runtime/virtio/net-device.test.js`. This builds a real `Vring` over an `ArrayBuffer`-backed fake memory and drives the device the way the kernel would. Use the existing `wl-device.test.js` as the style reference for constructing vrings in a test.

```js
import { test, expect } from "bun:test";
import { NetDevice, VIRTIO_NET_HDR_LEN } from "./net-device.js";
import { SharedQueues, makeSharedQueues } from "./shared-queues.js";
import { VRING_DESC_F_NEXT, VRING_DESC_F_WRITE } from "./vring.js";

// Minimal split-vring builder in a flat memory, returning offsets + helpers.
function makeVq(memory, base, num) {
  const dv = new DataView(memory.buffer);
  const desc = base, avail = base + num * 16, used = avail + 4 + num * 2 + 2;
  return {
    desc, avail, used, num,
    // describe one buffer at `addr` of `len`, writable if `write`.
    setDesc(i, addr, len, write, next) {
      const d = desc + i * 16;
      dv.setBigUint64(d, BigInt(addr), true);
      dv.setUint32(d + 8, len, true);
      dv.setUint16(d + 12, (write ? VRING_DESC_F_WRITE : 0) | (next != null ? VRING_DESC_F_NEXT : 0), true);
      dv.setUint16(d + 14, next ?? 0, true);
    },
    pushAvail(head) {
      const idx = dv.getUint16(avail + 2, true);
      dv.setUint16(avail + 4 + (idx % num) * 2, head, true);
      dv.setUint16(avail + 2, (idx + 1) & 0xffff, true);
    },
    usedIdx() { return dv.getUint16(used + 2, true); },
    usedElem(slot) { return { id: dv.getUint32(used + 4 + slot * 8, true), len: dv.getUint32(used + 8 + slot * 8, true) }; },
  };
}

function mkDevice() {
  const memory = { buffer: new ArrayBuffer(64 * 1024) };
  const shared = new SharedQueues(makeSharedQueues());
  const irqs = [];
  const d = new NetDevice({ dev: 2, irq: 10, memory, raiseInterrupt: (cpu, irq) => irqs.push([cpu, irq]), sharedQueues: shared, mac: [0x52,0x54,0x00,0xcb,0x00,0x02] });
  return { memory, d, irqs, makeVq };
}

test("getFeatures advertises MAC + STATUS", () => {
  const { d } = mkDevice();
  expect(d.getFeatures()).toBe((1n << 5n) | (1n << 16n));
});

test("configRead returns the MAC at offset 0", () => {
  const { d } = mkDevice();
  const out = new Uint8Array(6);
  d.configRead(0, out);
  expect([...out]).toEqual([0x52,0x54,0x00,0xcb,0x00,0x02]);
});

test("TX strips the virtio-net header and emits the ethernet frame", () => {
  const { memory, d } = mkDevice();
  const frames = [];
  d.setFrameSink((f) => frames.push(Uint8Array.from(f)));
  // TX queue = 1. Lay a single OUT descriptor: [hdr(12)][frame(4)].
  const vq = makeVq(memory, 0x1000, 8);
  const payloadAt = 0x4000;
  const dv = new DataView(memory.buffer);
  for (let i = 0; i < VIRTIO_NET_HDR_LEN; i++) dv.setUint8(payloadAt + i, 0);
  [0xde,0xad,0xbe,0xef].forEach((b, i) => dv.setUint8(payloadAt + VIRTIO_NET_HDR_LEN + i, b));
  vq.setDesc(0, payloadAt, VIRTIO_NET_HDR_LEN + 4, false, null);
  vq.pushAvail(0);
  d.setupQueue(1, vq.desc, vq.avail, vq.used, vq.num);
  d.onNotify(1);
  expect(frames.length).toBe(1);
  expect([...frames[0]]).toEqual([0xde,0xad,0xbe,0xef]);
  expect(vq.usedIdx()).toBe(1);
});

test("pushRx writes header+frame into an RX buffer and raises IRQ", () => {
  const { memory, d, irqs } = mkDevice();
  const vq = makeVq(memory, 0x1000, 8);
  vq.setDesc(0, 0x4000, 2048, true, null); // one writable RX buffer
  vq.pushAvail(0);
  d.setupQueue(0, vq.desc, vq.avail, vq.used, vq.num);
  const frame = Uint8Array.from([0x01,0x02,0x03]);
  expect(d.pushRx(frame)).toBe(true);
  expect(vq.usedIdx()).toBe(1);
  const { len } = vq.usedElem(0);
  expect(len).toBe(VIRTIO_NET_HDR_LEN + 3);
  const dv = new DataView(memory.buffer);
  expect([dv.getUint8(0x4000 + VIRTIO_NET_HDR_LEN), dv.getUint8(0x4000 + VIRTIO_NET_HDR_LEN + 1), dv.getUint8(0x4000 + VIRTIO_NET_HDR_LEN + 2)]).toEqual([1,2,3]);
  expect(irqs).toEqual([[0, 10]]);
});

test("pushRx returns false when no RX buffer is available", () => {
  const { memory, d } = mkDevice();
  const vq = makeVq(memory, 0x1000, 8);
  d.setupQueue(0, vq.desc, vq.avail, vq.used, vq.num); // no avail buffers
  expect(d.pushRx(Uint8Array.from([1,2,3]))).toBe(false);
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd ~/Code/nix-wasm && bun test runtime/virtio/net-device.test.js
```

Expected: FAIL — `Cannot find module './net-device.js'`.

- [ ] **Step 3: Implement `runtime/virtio/net-device.js`**

```js
// net-device.js — host model for the guest's stock virtio_net NIC over the
// `virtio_wasm` transport. GENERIC: knows nothing about tcpip.js or pc. It
// turns the TX/RX vrings into an ethernet-frame stream:
//   guest TX  -> strip virtio-net header -> frameSink(frame)
//   pushRx(frame) -> prepend zeroed header -> guest RX -> raiseIrq()
// The pc side (js/vnet/) connects frameSink/pushRx to a tcpip.js tap port.
import { VirtioWasmDevice } from "./device.js";

export const VIRTIO_NET_HDR_LEN = 12; // modern virtio_net header (no mrg_rxbuf)
const VIRTIO_NET_F_MAC = 1n << 5n;
const VIRTIO_NET_F_STATUS = 1n << 16n;
const RX = 0, TX = 1;

export class NetDevice extends VirtioWasmDevice {
  constructor(opts) {
    super(opts);
    this.mac = Uint8Array.from(opts.mac || [0x52, 0x54, 0x00, 0xcb, 0x00, 0x02]);
    this._linkUp = true;
    this._sink = null;
  }

  getFeatures() {
    return VIRTIO_NET_F_MAC | VIRTIO_NET_F_STATUS;
  }

  configRead(offset, bytes) {
    bytes.fill(0);
    // config space: [0..5] mac, [6..7] status (u16 LE)
    for (let i = 0; i < bytes.length; i++) {
      const o = offset + i;
      if (o < 6) bytes[i] = this.mac[o];
      else if (o === 6) bytes[i] = this._linkUp ? 1 : 0; // VIRTIO_NET_S_LINK_UP=1
      else bytes[i] = 0;
    }
  }

  setLinkUp(up) {
    this._linkUp = !!up;
  }

  setFrameSink(fn) {
    this._sink = fn;
  }

  onNotify(q) {
    if (q !== TX) return; // RX is host-driven via pushRx
    const vr = this.vring(TX);
    if (!vr) return;
    let serviced = 0, chain;
    while ((chain = vr.next())) {
      const buf = vr.readOut(chain);
      const frame = buf.length > VIRTIO_NET_HDR_LEN ? buf.subarray(VIRTIO_NET_HDR_LEN) : new Uint8Array(0);
      if (frame.length && this._sink) this._sink(Uint8Array.from(frame));
      vr.pushUsed(chain.head, 0); // TX buffers are read-only; used len = 0
      serviced++;
    }
    if (serviced) this.raiseIrq();
  }

  /** Deliver one inbound ethernet frame to the guest. Returns false if dropped. */
  pushRx(frame) {
    const vr = this.vring(RX);
    if (!vr) return false;
    const chain = vr.next();
    if (!chain) return false;
    if (vr.inCapacity(chain) < VIRTIO_NET_HDR_LEN + frame.length) {
      vr.pushUsed(chain.head, 0); // recycle; frame too big for this buffer
      return false;
    }
    const pkt = new Uint8Array(VIRTIO_NET_HDR_LEN + frame.length); // header zeroed
    pkt.set(frame, VIRTIO_NET_HDR_LEN);
    const written = vr.writeIn(chain, pkt);
    vr.pushUsed(chain.head, written);
    this.raiseIrq();
    return true;
  }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

```bash
cd ~/Code/nix-wasm && bun test runtime/virtio/net-device.test.js
```

Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add runtime/virtio/net-device.js runtime/virtio/net-device.test.js
git commit -m "feat(virtio): NetDevice host model (vring <-> ethernet frame stream)"
```

### Task 1.5: `[nix-wasm]` Wire NetDevice into the worker + main-thread RX/idle-wake

**Files:**
- Modify: `runtime/kernel-worker.js:225-300` (`get_virtio_device` — add the `VW_DEV_NET` branch) and the env-import region `:557-578` if needed.
- Modify: `runtime/kernel-host.js:98-145` + `:439-455` (mirror the host-side `WlDevice` idle-wake path for the net device, exposing the frame stream + `pushRx`).
- Modify: `runtime/index.js` (or wherever `bootNixSystem` returns its handle) to expose `net` on the boot handle: `{ readable, writable }` plus `setLinkUp`.

**Interfaces:**
- Consumes: `NetDevice` from `./virtio/net-device.js`.
- Produces: `bootNixSystem(...)` handle gains `handle.net = { readable: ReadableStream<Uint8Array>, writable: WritableStream<Uint8Array>, setLinkUp(up) }`. `readable` emits guest-egress ethernet frames; writing to `writable` calls `pushRx`. This is the seam pc consumes.

- [ ] **Step 1: Add the worker branch.** In `get_virtio_device` (`kernel-worker.js`), alongside `VW_DEV_WL`/`VW_DEV_ECHO`:

```js
const VW_DEV_NET = 2;
// …inside get_virtio_device, after the WL/ECHO branches:
} else if (id === VW_DEV_NET) {
  d = new NetDevice({ ...common, mac: [0x52, 0x54, 0x00, 0xcb, 0x00, 0x02] });
}
```

Add the import at top: `import { NetDevice } from "./virtio/net-device.js";`

- [ ] **Step 2: Mirror the host-side device on the main thread.** In `kernel-host.js`, following the `hostWl()`/`raiseHostWlIrq` pattern (the worker that owns the boot CPU publishes `raised_irqs[0]`'s address; reuse the same `wlRaisedIrqsAddr` + `hostWlQueues`). Construct a main-thread `NetDevice` (`dev:2, irq:10`) so RX injection + IRQ happen without postMessaging a parked worker. TX frames the worker reads are forwarded to the main thread (postMessage `{ t:'net_out', frame }`), enqueued on the `readable` stream.

```js
import { NetDevice } from "./virtio/net-device.js";
// … after hostWl() is defined:
let hostNetDevice = null;
const hostNet = () => {
  if (!hostNetDevice && wlRaisedIrqsAddr != null) {
    hostNetDevice = new NetDevice({
      dev: 2, irq: 10, memory,
      raiseInterrupt: raiseHostWlIrq, // same idle-wake OR/notify path
      sharedQueues: hostWlQueues,
      mac: [0x52, 0x54, 0x00, 0xcb, 0x00, 0x02],
    });
  }
  return hostNetDevice;
};

let netController = null;
const netReadable = new ReadableStream({ start: (c) => { netController = c; } });
const netWritable = new WritableStream({
  write: (frame) => { hostNet()?.pushRx(frame); },
});
// when a worker posts a guest-egress frame:
//   case 'net_out': netController?.enqueue(message.frame); break;
```

In the worker, after `NetDevice.onNotify(TX)` services frames, forward each to main via `postMessage({ t: 'net_out', frame })`. (The worker's `NetDevice.setFrameSink` posts; the main thread enqueues onto `netReadable`.)

- [ ] **Step 3: Expose `net` on the boot handle.** Where `bootNixSystem` builds its return object, add:

```js
net: {
  readable: netReadable,
  writable: netWritable,
  setLinkUp: (up) => hostNet()?.setLinkUp(up),
},
```

- [ ] **Step 4: Smoke-build the runtime** (no kernel rebuild needed — JS only):

```bash
cd ~/Code/nix-wasm && bun test runtime/  # existing runtime tests still green
```

Expected: PASS (no regressions in `wl-device.test.js`, `shared-queues`, etc.).

- [ ] **Step 5: Commit**

```bash
git add runtime/kernel-worker.js runtime/kernel-host.js runtime/index.js
git commit -m "feat(runtime): wire NetDevice into worker + main-thread RX idle-wake; expose handle.net stream"
```

### Task 1.6: `[nix-wasm]` Node self-test — guest↔tcpip.js ping + TCP over a static IP

**Files:**
- Create: `runtime/demo/node/net-spike.mjs`
- Modify: `package.json` test script region only if there's a spike runner list (otherwise leave; it's run directly).
- Dev-only: add `tcpip` to nix-wasm's node devDependencies (this harness is **not shipped** to pc; it's a test peer).

**Interfaces:**
- Consumes: `bootNode` from `./boot-node.mjs` (gains `handle.net`); `createStack` from `tcpip`.
- Produces: an exit-coded spike runner (0=PASS, 1=FAIL, 2=INCONCLUSIVE) mirroring `virtio-spike.mjs`.

- [ ] **Step 1: Add the dev dependency**

```bash
cd ~/Code/nix-wasm && bun add -d tcpip
```

- [ ] **Step 2: Write the spike runner** `runtime/demo/node/net-spike.mjs`:

```js
// net-spike.mjs — Phase 1 de-risk: prove the virtio-net plumbing end to end.
// Boots the busybox guest, statically configures eth0, attaches the guest's
// frame stream to a tcpip.js stack acting as 10.0.2.1, and checks ICMP + TCP.
//   PASS -> exit 0, FAIL -> exit 1, INCONCLUSIVE (panic/timeout) -> exit 2
import { bootNode } from "./boot-node.mjs";
import { createStack } from "tcpip";

const GUEST_IP = "10.0.2.2", GW = "10.0.2.1/24";

const s = await bootNode({ nix: false });
let code = 2;
try {
  if (!(await s.waitForPrompt(45000))) throw new Error("no shell prompt");

  // Host: tcpip.js stack as the gateway, tap piped to the guest NIC stream.
  const stack = await createStack();
  const tap = await stack.interfaces.createTap({ mac: "52:54:00:cb:00:01", ip: GW });
  s.handle.net.readable.pipeTo(tap.writable);
  tap.readable.pipeTo(s.handle.net.writable);
  s.handle.net.setLinkUp(true);

  // Guest: static IP + route (no DHCP in Phase 1).
  s.send(`ip addr add ${GUEST_IP}/24 dev eth0 && ip link set eth0 up && ip route add default via 10.0.2.1\n`);
  await new Promise((r) => setTimeout(r, 1500));

  // 1) host -> guest ICMP via tcpip.js ping session.
  const ping = await stack.ping.createSession({ host: GUEST_IP });
  const reply = await Promise.race([
    ping.probe ? ping.probe() : ping.next(),       // API: PingSession yields replies
    new Promise((_, rej) => setTimeout(() => rej(new Error("ping timeout")), 5000)),
  ]).catch((e) => e);
  const hostToGuest = reply && !(reply instanceof Error);
  console.log("[net-spike] host->guest ping:", hostToGuest ? "OK" : String(reply));

  // 2) guest -> host ICMP (lwIP auto-replies at the gateway).
  s.send("ping -c 1 -W 2 10.0.2.1; echo PINGRC=$?\n");
  const guestToHost = await s.waitForOutput(/PINGRC=0/, 6000);
  console.log("[net-spike] guest->host ping:", guestToHost ? "OK" : "FAIL");

  // 3) guest -> host TCP: host listens on 9099, guest connects with nc.
  let gotTcp = false;
  const listener = await stack.tcp.listen({ port: 9099 });
  (async () => {
    for await (const conn of listener) {
      const r = conn.readable.getReader();
      const { value } = await r.read();
      if (value && new TextDecoder().decode(value).includes("hello")) gotTcp = true;
      break;
    }
  })();
  s.send("echo hello | nc 10.0.2.1 9099\n");
  await new Promise((r) => setTimeout(r, 2500));
  console.log("[net-spike] guest->host tcp:", gotTcp ? "OK" : "FAIL");

  code = hostToGuest && guestToHost && gotTcp ? 0 : 1;
  if (code) console.log("[net-spike] console tail:\n" + s.snapshot().slice(-2000));
} catch (e) {
  console.log("[net-spike] INCONCLUSIVE:", e.message);
  console.log(s.snapshot().slice(-2000));
} finally {
  s.kill();
}
process.exit(code);
```

> Note: `nc` may not be in the curated busybox applet set. **Step 2a:** check `which nc` in a booted guest; if absent, either (a) enable the `NC` applet in `userspace/busybox.nix` (it is a single non-vfork applet — safe on NOMMU), rebuild userspace, or (b) replace test #3 with a guest `wget -q -O- http://10.0.2.1:9099/` against `stack.tcp.listen` returning a one-line HTTP response. Pick (a) if `nc` is clean; document the choice in the spike file header.

- [ ] **Step 3: Run the spike** (needs the Phase-1 kernel from Task 1.2 + the runtime from 1.5):

```bash
cd ~/Code/nix-wasm
LINUX_WASM_ARTIFACTS=/home/vbvntv/lwbuild/<artifacts> node runtime/demo/node/net-spike.mjs; echo "exit=$?"
```

Expected: `exit=0` with three `OK` lines. If a `PingSession` API method differs from the guess (`probe()`/`next()`/async iterator), fix the call to match the vendored `tcpip` types (`PingSession` in `node_modules/tcpip/dist/*.d.ts`) and re-run.

- [ ] **Step 4: Commit**

```bash
git add runtime/demo/node/net-spike.mjs package.json bun.lockb
git commit -m "test(virtio): node net-spike — guest<->tcpip.js ping + TCP over static IP"
```

**PHASE 1 GATE:** `net-spike.mjs` exits 0. The guest NIC and the frame-stream seam are proven. Sync the runtime to pc next.

---

# PHASE 2 — pc: vendor tcpip.js, the vnet service, wire the Linux guest

Outcome: in the real desktop, the Linux guest boots, gets an IP **via DHCP**, and guest↔gateway ping + a host TCP service reachable from the guest by name all work.

### Task 2.1: `[pc]` Vendor tcpip.js (+ dhcp/dns/v86) and re-sync the linux-wasm runtime

**Files:**
- Create: `vendor/tcpip/entry.mjs`, `vendor/tcpip/build.json`
- Modify: `vendor/package.json` (add `tcpip`, `@tcpip/dhcp`, `@tcpip/dns`, `@tcpip/v86`)
- Modify (sync): `vendor/linux-wasm/runtime/**` (pull Phase-1 `net-device.js` + worker/host wiring from nix-wasm), `vendor/linux-wasm/SOURCE.md`

**Interfaces:**
- Produces: `vendor/tcpip/tcpip.mjs` exporting `createStack`, `createDhcp` (from `@tcpip/dhcp`), DNS `serve` (from `@tcpip/dns`), `createV86NetworkStream` (from `@tcpip/v86`).

- [ ] **Step 1: Write the vendor entry surface** `vendor/tcpip/entry.mjs`:

```js
// Re-export surface for the vendored tcpip.js network stack (lwIP + WASM).
export { createStack } from "tcpip";
export { createDhcp } from "@tcpip/dhcp";
export { serve as serveDns } from "@tcpip/dns";
export { createV86NetworkStream } from "@tcpip/v86";
```

- [ ] **Step 2: Write `vendor/tcpip/build.json`** (mirror `vendor/trystero/build.json`'s shape):

```json
{
  "packages": ["tcpip", "@tcpip/dhcp", "@tcpip/dns", "@tcpip/v86"],
  "expects": ["createStack", "createDhcp", "serveDns", "createV86NetworkStream"],
  "tsNoCheck": true
}
```

- [ ] **Step 3: Add deps to `vendor/package.json`** and build:

```bash
cd ~/Code/pc/vendor && ./build.sh tcpip
```

Expected: `vendor/tcpip/tcpip.mjs` produced; `SOURCE.md` regenerated; the no-CDN grep guard in `build.sh` passes. The lwIP `.wasm` is bundled/inlined by the build — confirm no separate uncovered fetch (`grep -rn "fetch(" vendor/tcpip/tcpip.mjs` should only reference bundled/data-URL assets, not remote URLs).

> If the bundler emits a sidecar `.wasm` that loads via a relative URL, that's fine (same-origin, COEP-safe); ensure it's committed and the path is relative.

- [ ] **Step 4: Re-sync the linux-wasm runtime** from nix-wasm (per `vendor/linux-wasm/SOURCE.md` refresh steps) so `net-device.js` + the Phase-1 `kernel-worker.js`/`kernel-host.js` wiring land in pc:

```bash
# follow vendor/linux-wasm/SOURCE.md; typically an rsync of nix-wasm/runtime + artifacts
```

Verify `vendor/linux-wasm/runtime/virtio/net-device.js` exists and `handle.net` is exposed.

- [ ] **Step 5: Typecheck + commit**

```bash
cd ~/Code/pc && bunx tsc -p jsconfig.json
git add vendor/tcpip vendor/package.json vendor/bun.lock vendor/linux-wasm
git commit -m "feat(vendor): vendor tcpip.js (stack/dhcp/dns/v86); re-sync linux-wasm runtime with NetDevice"
```

### Task 2.2: `[pc]` `js/vnet/config.js` — pure config + validation (TDD)

**Files:**
- Create: `js/vnet/config.js`
- Create: `js/vnet/config.test.js`

**Interfaces:**
- Produces (all pure, no DOM/IDB at module load):
  - `DEFAULT_CONFIG` = `{ gatewayCidr: '10.0.2.1/24', dhcpStart: '10.0.2.100', dhcpEnd: '10.0.2.200', dnsServers: ['10.0.2.1'], dnsRecords: [{ name: 'gateway.cb', ip: '10.0.2.1' }] }`.
  - `parseCidr(cidr): { ip, prefix, netmask, network, broadcast }` (throws on malformed).
  - `validateConfig(cfg): { ok: true } | { ok: false, error: string }` — gateway inside its subnet; DHCP start/end inside subnet, start ≤ end, neither equal to the gateway; valid dotted-quad IPs.
  - `dhcpServeOptions(cfg): { leaseRange, serverIdentifier, netmask, router, dnsServers }` — the object passed to `@tcpip/dhcp` `serve()`.

- [ ] **Step 1: Write the failing test** `js/vnet/config.test.js`:

```js
import { test, expect } from "bun:test";
import { DEFAULT_CONFIG, parseCidr, validateConfig, dhcpServeOptions } from "./config.js";

test("parseCidr computes netmask + network", () => {
  const r = parseCidr("10.0.2.1/24");
  expect(r.ip).toBe("10.0.2.1");
  expect(r.prefix).toBe(24);
  expect(r.netmask).toBe("255.255.255.0");
  expect(r.network).toBe("10.0.2.0");
});

test("default config is valid", () => {
  expect(validateConfig(DEFAULT_CONFIG)).toEqual({ ok: true });
});

test("rejects gateway outside its subnet", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, gatewayCidr: "10.0.2.1/30", dhcpStart: "10.0.2.100", dhcpEnd: "10.0.2.200" });
  expect(r.ok).toBe(false);
});

test("rejects DHCP range outside the subnet", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, dhcpEnd: "10.0.3.50" });
  expect(r.ok).toBe(false);
});

test("rejects start > end", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, dhcpStart: "10.0.2.200", dhcpEnd: "10.0.2.100" });
  expect(r.ok).toBe(false);
});

test("rejects DHCP range that includes the gateway", () => {
  const r = validateConfig({ ...DEFAULT_CONFIG, dhcpStart: "10.0.2.1", dhcpEnd: "10.0.2.50" });
  expect(r.ok).toBe(false);
});

test("dhcpServeOptions maps to the @tcpip/dhcp shape", () => {
  expect(dhcpServeOptions(DEFAULT_CONFIG)).toEqual({
    leaseRange: { start: "10.0.2.100", end: "10.0.2.200" },
    serverIdentifier: "10.0.2.1",
    netmask: "255.255.255.0",
    router: "10.0.2.1",
    dnsServers: ["10.0.2.1"],
  });
});
```

- [ ] **Step 2: Run to verify it fails**

```bash
cd ~/Code/pc && bun test js/vnet/config.test.js
```

Expected: FAIL — module not found.

- [ ] **Step 3: Implement `js/vnet/config.js`**

```js
// config.js — pure config + validation for the virtual network (js/vnet).
// No DOM / IndexedDB at module load: safe under `bun test`.

export const DEFAULT_CONFIG = {
  gatewayCidr: "10.0.2.1/24",
  dhcpStart: "10.0.2.100",
  dhcpEnd: "10.0.2.200",
  dnsServers: ["10.0.2.1"],
  dnsRecords: [{ name: "gateway.cb", ip: "10.0.2.1" }],
};

const toLong = (ip) => {
  const p = ip.split(".");
  if (p.length !== 4) throw new Error(`bad ip: ${ip}`);
  return p.reduce((acc, o) => {
    const n = Number(o);
    if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error(`bad ip: ${ip}`);
    return (acc << 8) + n;
  }, 0) >>> 0;
};
const toIp = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 0xff).join(".");

export function parseCidr(cidr) {
  const [ip, prefixStr] = String(cidr).split("/");
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) throw new Error(`bad cidr: ${cidr}`);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const ipL = toLong(ip);
  return {
    ip, prefix,
    netmask: toIp(mask),
    network: toIp((ipL & mask) >>> 0),
    broadcast: toIp((ipL & mask | (~mask >>> 0)) >>> 0),
  };
}

export function validateConfig(cfg) {
  try {
    const { ip: gw, network, broadcast, netmask } = parseCidr(cfg.gatewayCidr);
    const maskL = toLong(netmask), netL = toLong(network);
    const inSubnet = (ip) => (toLong(ip) & maskL) >>> 0 === netL;
    const usable = (ip) => inSubnet(ip) && ip !== network && ip !== broadcast;
    if (!usable(gw)) return { ok: false, error: "gateway is not a usable host in its subnet" };
    if (!usable(cfg.dhcpStart)) return { ok: false, error: "DHCP start is outside the subnet" };
    if (!usable(cfg.dhcpEnd)) return { ok: false, error: "DHCP end is outside the subnet" };
    const s = toLong(cfg.dhcpStart), e = toLong(cfg.dhcpEnd), g = toLong(gw);
    if (s > e) return { ok: false, error: "DHCP start is after end" };
    if (g >= s && g <= e) return { ok: false, error: "DHCP range must not include the gateway" };
    for (const d of cfg.dnsServers || []) toLong(d);
    for (const r of cfg.dnsRecords || []) toLong(r.ip);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export function dhcpServeOptions(cfg) {
  const { ip: gw, netmask } = parseCidr(cfg.gatewayCidr);
  return {
    leaseRange: { start: cfg.dhcpStart, end: cfg.dhcpEnd },
    serverIdentifier: gw,
    netmask,
    router: gw,
    dnsServers: cfg.dnsServers,
  };
}
```

- [ ] **Step 4: Run to verify pass**

```bash
cd ~/Code/pc && bun test js/vnet/config.test.js
```

Expected: PASS (7 tests).

- [ ] **Step 5: Lint/format/typecheck + commit**

```bash
cd ~/Code/pc && bun run lint && bun run format:check && bunx tsc -p jsconfig.json
git add js/vnet/config.js js/vnet/config.test.js
git commit -m "feat(vnet): pure network config + validation"
```

### Task 2.3: `[pc]` `js/vnet/index.js` — the virtual-network service

**Files:**
- Create: `js/vnet/index.js`

**Interfaces:**
- Consumes: `createStack`, `createDhcp`, `serveDns` from `../../vendor/tcpip/tcpip.mjs`; `DEFAULT_CONFIG`/`parseCidr`/`dhcpServeOptions` from `./config.js`; `on`/`emit` from `../bus.js`.
- Produces a singleton service:
  - `getConfig(): Config` / `setConfig(cfg): Promise<void>` (persisted; restarts servers if enabled).
  - `enable(): Promise<void>` / `disable(): Promise<void>` / `isEnabled(): boolean`.
  - `addPort(stream: {readable, writable}): { id: string, detach(): void }` — creates a tap, pipes both directions, adds it to the bridge.
  - `getStatus(): { enabled, gateway, cidr, ports: {id}[], leases: {mac,ip,hostname}[] }`.
  - `ping(ip, { timeoutMs }): Promise<boolean>`.
  - bus topic `TOPIC_VNET_STATE` emitted on enable/disable/config/lease change.

- [ ] **Step 1: Implement `js/vnet/index.js`**

```js
// index.js — the self-contained virtual network service (js/vnet).
// Owns ONE tcpip.js lwIP node: an L2 bridge holding the gateway IP, with a tap
// port per attached guest. DHCP + DNS run on the bridge. Shared by the Linux
// app, the Machines (v86) app, and the settings-network control panel.
// Do NOT import app code here, and do NOT import this from vendor/linux-wasm.
import { createStack, createDhcp, serveDns } from "../../vendor/tcpip/tcpip.mjs";
import { DEFAULT_CONFIG, parseCidr, dhcpServeOptions, validateConfig } from "./config.js";
import { emit } from "../bus.js";

export const TOPIC_VNET_STATE = "vnet:state";
const GW_MAC = "52:54:00:cb:00:01";
const STORE_KEY = "yore.vnet.config";

let config = loadConfig();
let stack = null, bridge = null, dhcpServer = null, dnsHandle = null;
let enabled = false;
const ports = new Map(); // id -> { tap, abort }
let nextPortId = 1;

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : { ...DEFAULT_CONFIG };
  } catch { return { ...DEFAULT_CONFIG }; }
}
function persist() { try { localStorage.setItem(STORE_KEY, JSON.stringify(config)); } catch {} }
function announce() { emit(TOPIC_VNET_STATE, getStatus()); }

export function getConfig() { return { ...config }; }
export function isEnabled() { return enabled; }

export async function setConfig(next) {
  const v = validateConfig(next);
  if (!v.ok) throw new Error(v.error);
  config = { ...next };
  persist();
  if (enabled) { await disable(); await enable(); } else announce();
}

export async function enable() {
  if (enabled) return;
  const { ip: gw, prefix } = parseCidr(config.gatewayCidr);
  stack = await createStack();
  // Bridge with no ports yet; tap ports are added by addPort and attached.
  bridge = await stack.interfaces.createBridge({ ports: [], mac: GW_MAC, ip: `${gw}/${prefix}` });
  dhcpServer = await (await createDhcp(stack.udp)).serve(dhcpServeOptions(config));
  dnsHandle = await serveDns(stack, buildDnsRecords(config));
  enabled = true;
  // Re-attach any ports registered while disabled.
  for (const p of ports.values()) await attachPort(p);
  announce();
}

export async function disable() {
  if (!enabled) return;
  for (const p of ports.values()) p.abort?.abort();
  try { dhcpServer?.stop?.(); } catch {}
  try { dnsHandle?.stop?.(); } catch {}
  try { if (bridge) await stack.interfaces.remove(bridge); } catch {}
  stack = bridge = dhcpServer = dnsHandle = null;
  enabled = false;
  announce();
}

function buildDnsRecords(cfg) {
  // @tcpip/dns serve() record map: { 'name': 'ip' }. Refine to its exact shape
  // against vendor types if needed.
  const recs = {};
  for (const r of cfg.dnsRecords || []) recs[r.name] = r.ip;
  return recs;
}

async function attachPort(p) {
  const { ip } = parseCidr(config.gatewayCidr);
  const net = parseCidr(config.gatewayCidr);
  const tap = await stack.interfaces.createTap({ mac: p.mac }); // no IP: pure bridge port
  p.tap = tap;
  p.abort = new AbortController();
  p.stream.readable.pipeTo(tap.writable, { signal: p.abort.signal }).catch(() => {});
  tap.readable.pipeTo(p.stream.writable, { signal: p.abort.signal }).catch(() => {});
  await stack.interfaces.createBridge({ ports: [...currentTaps(), tap], mac: GW_MAC, ip: `${net.ip}/${net.prefix}` });
}
function currentTaps() { return [...ports.values()].map((p) => p.tap).filter(Boolean); }

export function addPort(stream, opts = {}) {
  const id = `port${nextPortId++}`;
  const mac = opts.mac || `52:54:00:cb:01:${String(nextPortId).padStart(2, "0")}`;
  const p = { id, stream, mac, tap: null, abort: null };
  ports.set(id, p);
  if (enabled) attachPort(p).then(announce);
  return {
    id,
    detach() {
      p.abort?.abort();
      ports.delete(id);
      announce();
    },
  };
}

export function getStatus() {
  return {
    enabled,
    gateway: enabled ? parseCidr(config.gatewayCidr).ip : null,
    cidr: config.gatewayCidr,
    ports: [...ports.values()].map((p) => ({ id: p.id, mac: p.mac })),
    leases: dhcpServer?.leases ? [...dhcpServer.leases].map(leaseShape) : [],
  };
}
function leaseShape(l) {
  // dhcpServer.leases element shape — normalize against vendor types.
  return { mac: l.mac ?? l.clientMac, ip: l.ip ?? l.address, hostname: l.hostname ?? null };
}

export async function ping(ip, { timeoutMs = 3000 } = {}) {
  if (!enabled) return false;
  try {
    const session = await stack.ping.createSession({ host: ip });
    const reply = await Promise.race([
      (session.probe ? session.probe() : session.next()),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs)),
    ]);
    return !!reply;
  } catch { return false; }
}
```

> Note the two refinement points flagged inline (`buildDnsRecords` record shape, `leaseShape`/`PingSession` API). Pin them against `vendor/tcpip` `.d.ts` during implementation — they don't change the public surface of this module.

- [ ] **Step 2: Manual sanity in the browser console** (after a no-store dev server is up, see CLAUDE.md Dev loop):

```js
const vnet = await import('/js/vnet/index.js');
await vnet.enable(); console.log(vnet.getStatus()); await vnet.disable();
```

Expected: `getStatus()` shows `enabled:true`, the gateway `10.0.2.1`, empty ports/leases; no console errors; `disable()` returns cleanly.

- [ ] **Step 3: Lint/format/typecheck + commit**

```bash
cd ~/Code/pc && bun run lint && bun run format:check && bunx tsc -p jsconfig.json
git add js/vnet/index.js
git commit -m "feat(vnet): virtual-network service (stack + bridge + dhcp + dns + addPort + ping)"
```

### Task 2.4: `[pc]` Wire the Linux guest's NIC into vnet

**Files:**
- Modify: `js/linux/kernel-service.js` (attach `handle.net` to vnet when the kernel boots; detach on shutdown).
- Modify (if needed): `js/apps/linux/index.js` (ensure vnet is enabled when networking is on; set link state).

**Interfaces:**
- Consumes: `handle.net` (`{ readable, writable, setLinkUp }`) from the booted kernel; `addPort`/`isEnabled`/`enable` from `js/vnet/index.js`.

- [ ] **Step 1: Attach on boot.** In `kernel-service.js`, after `bootNixSystem` returns the handle and the kernel is up, attach the NIC to vnet if vnet is enabled, and reflect link state:

```js
import * as vnet from "../vnet/index.js";
// … after boot:
let netPort = null;
if (handle.net) {
  if (!vnet.isEnabled()) await vnet.enable(); // policy: bring the LAN up with the guest
  netPort = vnet.addPort(handle.net, { mac: "52:54:00:cb:00:02" });
  handle.net.setLinkUp(vnet.isEnabled());
}
// … in the shutdown path:
netPort?.detach();
```

- [ ] **Step 2: Decide enable policy.** For v1, enabling vnet on kernel boot is the simplest path to "guest has network out of the box." (The control panel in Phase 3 can flip it off.) Keep the policy in one place (`kernel-service.js`) so Phase 3 can change it to "follow the saved vnet enabled flag."

- [ ] **Step 3: Verify in a real browser** (the path the sandbox can't fully reach — do this on a running dev server / PR preview per CLAUDE.md). Boot a Linux terminal, then:

```
ip addr add 10.0.2.2/24 dev eth0 && ip link set eth0 up
ping -c1 10.0.2.1
```

Expected: ping replies (guest↔gateway). Capture the terminal output. (DHCP comes in Task 2.5; static proves the wiring.)

- [ ] **Step 4: Commit**

```bash
cd ~/Code/pc && bunx tsc -p jsconfig.json
git add js/linux/kernel-service.js js/apps/linux/index.js
git commit -m "feat(linux): attach guest virtio-net NIC to the vnet bridge on boot"
```

### Task 2.5: `[pc]` Guest DHCP — udhcpc with a static-config fallback (SPIKE)

**Files:**
- Modify (nix-wasm, then re-sync): `userspace/busybox.nix` (enable `udhcpc` applet), a `udhcpc` default.script in the initramfs, and the guest init to run `udhcpc -i eth0` at boot.
- OR fallback: a guest init line that statically configures `eth0` from a kernel cmdline / a fixed address.

**Why a spike:** busybox is `CONFIG_NOMMU=y` with vfork applets disabled. `udhcpc` execs its lease script via vfork/exec — a NOMMU landmine in this tree (see memory `nix-port-busybox-fork`). Confirm `udhcpc` actually configures `eth0` under NOMMU before committing to it.

**Acceptance criteria:**
- **PASS:** guest boot runs `udhcpc`, the lease script applies the address, `ip addr show eth0` shows `10.0.2.100` (first pool address), and `ping 10.0.2.1` works — all with **no manual `ip addr`**.
- **FAIL (udhcpc vfork/exec breaks on NOMMU):** fall back to static config at boot (`ip addr add … ` baked into init, or a tiny C DHCP-discover client), and file a follow-up issue to revisit udhcpc. v1 still ships a working guest network, just not via the in-guest DHCP client.

- [ ] **Step 1 (nix-wasm): enable the udhcpc applet** in `userspace/busybox.nix`'s enable list (`UDHCPC`, plus `IFCONFIG`/`IP` already present), rebuild userspace + initramfs:

```bash
cd ~/Code/nix-wasm && LW_WORK=/home/vbvntv/lwbuild ./build.sh userspace
```

- [ ] **Step 2: add the lease script** (`/usr/share/udhcpc/default.script`) into the initramfs (via `userspace/initramfs.nix`) — the standard busybox script that applies `$ip`/`$subnet`/`$router`/`$dns`.

- [ ] **Step 3: run udhcpc at boot** (guest init): `udhcpc -i eth0 -q -n` after `ip link set eth0 up`.

- [ ] **Step 4: test against the real @tcpip/dhcp server.** Re-sync the runtime to pc, then in a real browser boot a Linux terminal (vnet enabled → `createDhcp().serve()` running) and check:

```
ip addr show eth0   # expect 10.0.2.100/24
ping -c1 10.0.2.1
```

Expected (PASS): address auto-assigned, ping OK. Capture output.

- [ ] **Step 5: if FAIL, implement the static fallback** in guest init and document it. Either way, the guest comes up networked.

- [ ] **Step 6: Commit** (nix-wasm userspace changes, then pc re-sync)

```bash
# nix-wasm:
git add userspace/busybox.nix userspace/initramfs.nix && git commit -m "feat(userspace): udhcpc client + lease script for guest DHCP"
# pc:
git add vendor/linux-wasm && git commit -m "chore(vendor): re-sync linux-wasm runtime/artifacts with udhcpc guest DHCP"
```

**PHASE 2 GATE:** in a real browser, the Linux guest boots and reaches `10.0.2.1` (via DHCP if the spike passed, else static), and a host `stack.tcp.listen` service resolves + connects. Screenshot the terminal.

---

# PHASE 3 — pc: the control panel app

Outcome: a `settings-network` windowed app to enable/disable the LAN and edit gateway/CIDR/DHCP/DNS, with live status.

### Task 3.1: `[pc]` Scaffold the `settings-network` app

**Files:**
- Create: `js/apps/settings-network/manifest.js`, `index.js`, `template.html`, `style.css`
- Modify: `js/app-registry.js` (register the lazy thunk)
- Possibly: `img/icons/yore/` + `css/icons.css` (a network glyph if none fits) → then `python3 scripts/build-icon-manifest.py`

**Interfaces:**
- Consumes: `mountWindow` from `js/app-mount.js`; `getConfig`/`setConfig`/`enable`/`disable`/`isEnabled`/`getStatus`/`TOPIC_VNET_STATE` from `js/vnet/index.js`; `on` from `js/bus.js`; `importCss`/`loadTemplate`; `paintGlyph`; dialog helpers.

- [ ] **Step 1: Manifest** `js/apps/settings-network/manifest.js`:

```js
export const manifest = {
  label: "Network",
  kind: "app",
  category: "system",
  icon: "px-network", // reuse if present; else draw one in img/icons/yore/
  description: "Configure the self-contained virtual network (gateway, DHCP, DNS).",
  module: () => import("./index.js"),
};
```

- [ ] **Step 2: Register** in `js/app-registry.js` following the existing settings-* entries (lazy thunk; do not eager-import).

- [ ] **Step 3: Template + style** (`template.html` `tpl-settings-network`, `style.css`) using `yore-toolbar`/`yore-statusbar`/form controls — bare selectors (shadow is the scope), `:host([mobile])` for mobile. Theme tokens for color; `var(--cursor-*)` for cursors.

- [ ] **Step 4: Verify it launches** (registry-driven, headless per CLAUDE.md visual loop). Capture an after screenshot.

- [ ] **Step 5: Commit**

```bash
cd ~/Code/pc && bun run lint && bun run format:check && bunx tsc -p jsconfig.json
git add js/apps/settings-network js/app-registry.js
git commit -m "feat(settings-network): scaffold the virtual-network control panel"
```

### Task 3.2: `[pc]` Control-panel behavior — toggle, edit, validate, live status

**Files:**
- Modify: `js/apps/settings-network/index.js`, `template.html`, `style.css`

**Interfaces:**
- Consumes: the full `js/vnet/index.js` surface + `validateConfig` from `js/vnet/config.js`.

- [ ] **Step 1: Enable/disable toggle** bound to `vnet.enable()`/`vnet.disable()`; reflect `vnet.isEnabled()`.
- [ ] **Step 2: Config form** (gateway CIDR, DHCP start/end, DNS servers, DNS records) → on Save, call `vnet.setConfig(...)`; on validation error (thrown), show the message inline (NOT `alert`).
- [ ] **Step 3: Live status** — subscribe to `TOPIC_VNET_STATE` via `on(...)`; render attached ports + DHCP leases (guest IP/hostname) in a `yore-table` or bespoke rows; show link/enabled state in the `yore-statusbar`. Unsubscribe in `onQuit`.
- [ ] **Step 4: Verify end-to-end in a real browser** — open the panel, toggle on, boot a Linux guest, watch its lease appear; edit the DHCP range and confirm validation rejects a bad range. Capture before/after screenshots (per CLAUDE.md screenshot convention: `.screenshots/<branch>/` + sidecar `.md`).
- [ ] **Step 5: Commit**

```bash
cd ~/Code/pc && bun run lint && bun run format:check && bunx tsc -p jsconfig.json
git add js/apps/settings-network
git commit -m "feat(settings-network): enable/disable, config editing, live leases"
```

**PHASE 3 GATE:** the control panel drives the LAN; leases appear live; bad config is rejected. Open the PR (per CLAUDE.md: screenshots committed, CI gates green).

---

# Deferred / fast-follows (designed-for, out of this plan's scope)

These are intentionally **not** built here (per the spec's v1 cut). Each is a small additive change against the seams above:

- **v86 attach (Machines app).** In `js/apps/machines/backends/v86.js` `boot()`, when `vnet.isEnabled()`, `const port = vnet.addPort(createV86NetworkStream(emulator), { mac })`; `port.detach()` on power-off. No change to the Machines manager shell or to `js/vnet/`.
- **PC-shell ping.** Add `ping` as a host-bridged shell command (the grep/sed/awk applet pattern in `js/apps/terminal/`) that calls `vnet.ping(ip)`. No WASI socket work.
- **Full WASI sockets for the PC shell.** A separate, larger effort (sock_* futex OPs mapped to tcpip.js TCP/UDP, busybox rebuilt with net applets). Its own spec.

---

## Self-Review (against the spec)

**Spec coverage:** virtio-net guest driver → 1.1-1.3; net-device.js seam → 1.4-1.5; node self-test → 1.6; vendoring tcpip/dhcp/dns/v86 → 2.1; vnet service (bridge/dhcp/dns/addPort/ping/config) → 2.2-2.3; Linux guest wiring → 2.4; guest DHCP → 2.5; control panel → 3.1-3.2; multi-participant bridge → 2.3 (`addPort` + bridge re-create); v86 + PC-shell fast-follows → Deferred section. All spec sections map to tasks.

**Placeholder scan:** the two genuine unknowns (stock-driver viability, udhcpc-on-NOMMU) are explicit **SPIKE** tasks with PASS/FAIL acceptance criteria and fallbacks — not hidden TODOs. Inline "refine against vendor `.d.ts`" notes (DNS record shape, lease shape, PingSession method) are bounded API-pinning, not missing logic.

**Type consistency:** `handle.net = { readable, writable, setLinkUp }` is produced in 1.5 and consumed in 1.6 + 2.4. `NetDevice` API (`getFeatures`/`configRead`/`onNotify`/`setFrameSink`/`pushRx`/`setLinkUp`/`VIRTIO_NET_HDR_LEN`) defined in 1.4, used in 1.5. `vnet` surface (`enable`/`disable`/`isEnabled`/`addPort`/`getStatus`/`getConfig`/`setConfig`/`ping`/`TOPIC_VNET_STATE`) defined in 2.3, consumed in 2.4 + 3.x. `config.js` surface (`DEFAULT_CONFIG`/`parseCidr`/`validateConfig`/`dhcpServeOptions`) defined in 2.2, used in 2.3. Consistent.
