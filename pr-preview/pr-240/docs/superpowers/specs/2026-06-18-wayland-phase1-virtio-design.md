# Wayland Phase 1 — virtio transport + virtio_wl + Sommelier — design

**Status:** design (post Phase-0-GO); sub-step 1a ready to spike
**Date:** 2026-06-18
**Parent:** `2026-06-18-wayland-guest-gui-design.md` (Phase 1). Phase 0 (kernel primitives) is GO.

## Goal

Stand up the virtio path so a guest Wayland client can reach a host (JS) compositor:
**guest stock libwayland → `wayland-0` AF_UNIX → Sommelier → `/dev/wl0` (virtio_wl) →
`virtio_wasm` transport (vring in shared RAM) → JS virtio-wl device model → (Phase 2:
Greenfield).** Phase 1's deliverable is the transport + driver + proxy proven by a **stock
libwayland registry handshake completing end-to-end** through real Sommelier + real
`virtio_wl`, with the JS device as a stub compositor (no pixels yet).

## Mechanism (confirmed by investigation)

- **virtio core is in-tree** (`drivers/virtio/{virtio.c,virtio_ring.c,…}`); enable
  `CONFIG_VIRTIO=y` + `CONFIG_VIRTIO_MENU=y` + a new `CONFIG_VIRTIO_WASM`.
- **No DMA needed.** A transport that does NOT advertise `VIRTIO_F_ACCESS_PLATFORM` makes
  `vring_use_map_api()` false → `vring_alloc_queue` uses `alloc_pages_exact` +
  `*map_handle = virt_to_phys(queue)`. On nommu `virt_to_phys` is identity, so descriptor
  addresses ARE raw `WebAssembly.Memory` byte offsets the host indexes directly. (`arch/wasm`
  has no DMA layer — this is the only viable path, and it's the right one.)
- **Kick (guest→host):** `extern void wasm_virtio_notify(u32 queue)` in the transport `.c` —
  auto-imported from `env` (same pattern as 9P's `wasm_driver_9p_request`); JS adds it to
  `host_callbacks` in `runtime/kernel-worker.js`.
- **Interrupt (host→guest):** the host calls the existing guest export
  `instance.exports.raise_interrupt(0, IRQ)` (irqs 2–63 free; `init_IRQ` already wires
  `handle_simple_irq` + `wasm_irq_chip` for them). **Never exercised before — 1a's core risk.**
- **No new SAB ring.** The vring lives in normal kernel memory inside the existing
  `WebAssembly.Memory`; the host reads/writes descriptors at the identity offsets. The
  `runtime/ninep/transport.js` doorbell loop is a structural template for the JS device loop,
  not a reused carrier.
- **JS device model** lives in a new `runtime/virtio/` (`device.js`/`transport.js`/`protocol.js`),
  analogous to `runtime/ninep/`; hooked via the `wasm_virtio_notify` import + `raise_interrupt`.

## Decomposition (each sub-step = its own plan → execute → review)

### 1a — virtio core + minimal `virtio_wasm` transport + echo device (THE de-risking spike) ← next
Prove the transport end-to-end with the simplest possible device, before the heavy
virtio_wl/Sommelier work.
- **Kernel:** enable `CONFIG_VIRTIO`/`CONFIG_VIRTIO_MENU`; write `drivers/virtio/virtio_wasm.c`
  — a minimal transport implementing `virtio_config_ops` (static config space; `status`
  tracking; `get/finalize_features` with no `VIRTIO_F_ACCESS_PLATFORM`; `find_vqs` creating
  one vq via `vring_create_virtqueue` + `request_irq` on a chosen free irq; `del_vqs`), and
  `extern void wasm_virtio_notify(u32 q)`. Register one device with a chosen id; a tiny
  in-kernel test driver (or a misc char dev) bound to it does a one-buffer request→response.
- **Runtime:** wire `wasm_virtio_notify` into `kernel-worker.js`'s `env`; a minimal JS device
  model (`runtime/virtio/`) that reads the kicked descriptor chain from `memory.buffer` at the
  identity offset, writes a used-buffer reply, and calls `instance.exports.raise_interrupt(0, IRQ)`.
- **Test (Node harness):** a guest userspace round-trip (e.g. `open`+`write`/`read` on the
  test char dev, or a kernel self-test printing a `RESULT virtio_wasm PASS` marker on boot)
  driven by `runtime/node/` (reuse the Phase-0 `bootNode` pattern). Marker greps PASS.
- **De-risks:** (1) `raise_interrupt` wakes the guest from an async host call; (2) nommu vring
  descriptor offsets read correctly host-side; (3) `find_vqs`/`request_irq` on a software irq;
  (4) CONFIG_VIRTIO builds on this kernel.

### 1b — port `virtio_wl`
Lift ChromeOS `drivers/virtio/virtio_wl.c` + `include/uapi/linux/virtwl.h`; nommu-adapt its
`dma_alloc_coherent` allocations → `alloc_pages_exact` + identity `dma_addr_t` (same as the
vring); expose `/dev/wl0`. Bind it to the `virtio_wasm` transport (device id `VIRTIO_ID_WL`).
Test: `open("/dev/wl0")` + a basic `VIRTWL_IOCTL_NEW` round-trip via the JS device stub.

### 1c — build Sommelier (cross → wasm32)
New Nix derivation; target the **virtwl/`wl_shm`** path (`-Dxwayland=false`, no gbm/drm/EGL).
Deps: wayland-client (cross-builds already), wayland-protocols, pixman. Runs in-guest serving
`$XDG_RUNTIME_DIR/wayland-0`, bridging to `/dev/wl0`.

### 1d — JS host virtio-wl device model (stub compositor) + end-to-end handshake
Flesh out `runtime/virtio/` to speak the virtwl command protocol (NEW_CTX/NEW_PIPE/SEND…) and
act as a minimal Wayland server stub (registry/globals) — enough that a **stock libwayland
client** run in the guest (`wl_display_connect` → registry roundtrip → disconnect) completes
through Sommelier + virtio_wl + the transport. **Phase 1 deliverable.** (Real compositing =
Phase 2, Greenfield.)

## Riskiest unknowns (carry into 1a)
1. **`raise_interrupt` from the host is unproven** — does `memory.atomic.notify` wake the
   kernel's idle/cpu_relax loop from an async host call? If not, the interrupt path needs a
   different signal (and the whole transport design bends). **Validate first in 1a.**
2. **nommu vring offset arithmetic** — a stray `PAGE_OFFSET`/`__pa` mismatch corrupts transfers
   silently. Verify the host reads exactly what the guest wrote.
3. **`virtio_wl` `dma_alloc_coherent` adaptation** (1b).
4. **Sommelier's virtio-gpu drift** — pin a version/config that keeps the lightweight virtwl path (1c).

## Where the work lands
- Kernel: `nix-wasm` `kernel.nix` (config) + `drivers/virtio/virtio_wasm.c` (new, via a kernel
  patch in `patches/kernel/`) — built in the worktree off `origin/master`.
- Runtime JS: `nix-wasm` `runtime/virtio/` + `kernel-worker.js`/`kernel-host.js` wiring, and a
  `runtime/node/` test runner.
- Later: `virtio_wl` patch (1b), `sommelier.nix` (1c), fuller `runtime/virtio/` device (1d).
- pc consumes the result later (vendored runtime + Greenfield) in Phase 2.
