# Native Wayland GUI for the guest Linux — design

**Status:** design approved in brainstorm; Phase 0 ready to plan
**Date:** 2026-06-18
**Topic:** Run real guest-Linux Wayland clients, composited by a vendored Greenfield
compositor on pc's main thread, with each toplevel surfaced as a first-class pc window.

---

## Goal

Today pc's `linux` app is a real Linux kernel (`vendor/linux-wasm/vmlinux.wasm`,
joelseverin wasm-arch port) running busybox/musl — but it is **purely a text TTY**:
no framebuffer, no DRM, no graphics. This project gives it a graphical desktop the
honest way: **real Linux GUI processes**, running unmodified Wayland clients, displayed
through an **in-browser Wayland compositor (Greenfield)** running on pc's host, with
each guest window appearing as a normal **pc yore-window**.

First/north-star target: **`~/Code/wl-eyes`** — a 348-line stock native Wayland client
(`wl_shm` + `xdg-shell` + `wl_pointer`, no toolkit, no emscripten). It exercises every
hard unknown at once, so "wl-eyes runs as a guest process in a pc window" is the proof.

---

## Locked decisions

| # | Decision | Rationale |
|---|----------|-----------|
| 1 | **Real guest processes** — apps are actual Linux processes in `vmlinux.wasm`, not browser-side emscripten modules. | The honest "Linux GUI apps in the browser." |
| 2 | **Stock kernel sockets** — the app uses unmodified libwayland over a real `AF_UNIX` `wayland-0`; patch the guest kernel where primitives are missing. | Purest; a stock binary Just Works. Kernel patching is routine in this project. |
| 3 | **Per-toplevel pc windows** — each Wayland toplevel maps to its own yore-window (pc titlebar, taskbar, WM); Greenfield's own server-side decorations suppressed. | Truest "integrated into pc"; matches pc's desktop metaphor. |
| 4 | **Transport = virtio over a custom `virtio_wasm` transport (NOT virtio-mmio), reusing the real ChromeOS components on the guest** — vrings in shared kernel memory; guest→host kick via a host import; host→guest used-buffer interrupt via the arch's `raise_interrupt()`. On top: the **real `virtio_wl` driver** (ported into the kernel) exposing `/dev/wl0`; **real Sommelier** as `waylandproxyd`. Only the host-side virtio-wl *device model* is reimplemented in JS (the browser can't run crosvm). | virtio-mmio relies on trapped MMIO register access, which this arch can't provide passively (asm-generic plain-memory IO, no host trap). But virtio's transport is pluggable, and the arch already exposes the two primitives needed: host-callable `raise_interrupt(cpu,irq)` (irqs 2–63 free) for the interrupt, and the `trans_cb` host-import pattern for the kick. Reuses the proven 9P mechanism; real driver + Sommelier ride on top unmodified. |
| 5 | **Memory-agnostic buffers via virtio shared-memory regions** — never assume a single globally-readable guest SAB; every shm/dmabuf buffer flows through a host-visible virtio region. | Survives the parallel per-process-`WebAssembly.Memory` effort (early/unproven) unchanged. virtio's explicit shared regions are host-visible *by construction*, not "because all RAM happens to be one SAB." |

---

## Prior art (do not reinvent)

ChromeOS runs guest Wayland clients against a host compositor over virtio:

- **virtio-wl** (`virtwl`, `/dev/wl0`): a virtio device that tunnels the Wayland byte
  stream and manages shared buffer handles ("vfds").
- **Sommelier**: a guest-side userspace proxy that serves a local `wayland-0` AF_UNIX
  socket and bridges it to the host compositor through `/dev/wl0`.
- crosvm implements the host end of virtio-wl and forwards to the host compositor,
  managing shared memory (host shmem / virtio-gpu blob resources).

Our mapping: **crosvm → pc host JS (reimplemented)**, **host compositor → Greenfield**,
**guest = `vmlinux.wasm`**, **`waylandproxyd` = real Sommelier**, **vring transport → a SAB**.

**Reuse strategy — use the real components everywhere they run on the guest; reimplement
only what the browser forces:**

| Component | Where | Plan |
|-----------|-------|------|
| `virtio_wl` driver (`drivers/virtio/virtio_wl.c`, uapi `linux/virtwl.h`) | guest kernel | **Port the real ChromeOS driver** onto our virtio core + transport. |
| **Sommelier** (`vm_tools/sommelier`) | guest userspace | **Build the real proxy for the guest**, used as `waylandproxyd`. |
| virtio-wl device (`devices/src/virtio/wl.rs`) | host | **Reimplement in JS** to the same virtio-wl ABI (crosvm is Rust; host is a browser). `wl.rs` is the reference. |
| virtio-mmio-over-SAB transport | both | **Custom** (inherently our environment). |

Caveats:
- `virtio_wl` is **not mainline** — lift from the ChromeOS kernel; expect nommu adaptation
  (vmalloc/DMA patterns).
- **Modern Sommelier drifts toward virtio-gpu/gbm** for buffer allocation. The lighter
  **virtwl/`wl_shm` path** — all wl-eyes needs — may need an older Sommelier or a specific
  build config. Full virtio-gpu cross-domain (drm/virtio-gpu + rutabaga) is **out of scope**.
- Building Sommelier pulls in libwayland + pixman + the virtwl uapi header (modest; the SDK
  sysroot already builds wayland/xdg-shell).

---

## Architecture

### End-to-end data path

```
guest: wl-eyes  (stock libwayland-client)
   │  AF_UNIX  $XDG_RUNTIME_DIR/wayland-0      (+ SCM_RIGHTS for the shm pool fd)
   ▼
guest: waylandproxyd  (Sommelier role)
   │  serves wayland-0; tunnels the Wayland wire + buffer vfds
   │  via /dev/wl0
   ▼
guest kernel: virtio_wl driver  ──►  custom virtio_wasm transport
   │   kick = host import; irq = host-callable raise_interrupt(); vrings in shared RAM
   ▼
host JS: virtio-wl device model  (the "crosvm" end, in JS)
   │  - drains the vring; reconstructs the Wayland wire + vfds
   │  - resolves each buffer vfd to a host-visible virtio shared-memory region
   ▼
host JS: GuestConnectionHandler  ──►  Greenfield client connection
   │  - feeds frames into Greenfield exactly like its web:// MessagePort path
   │  - wl_shm buffer = the virtio region (zero-copy when host-backed)
   ▼
host JS: Greenfield compositor  (vendored, runs on pc's main thread)
   │  DOM-windows mode: surfaceContentUpdated → ImageBitmap per toplevel
   ▼
pc: each toplevel → a yore-window
     - drawImage(bitmap) into the window's <canvas>
     - pc pointer/keyboard forwarded back into the surface
     - surface create/destroy/title  ↔  mountWindow / closeWindow / setTitle
     - taskbar entry; close button → xdg_toplevel.close; teardown
```

### Host side (pc)

- **Vendor a built Greenfield** into `vendor/greenfield/` as ES modules (per pc's
  vendoring rule: build it, don't hand-edit, reference relatively). The compositor
  bundle is ~5.8 MB with xkbcommon+pixman inlined — comparable to `vmlinux.wasm`
  (6 MB) already vendored. pc is already cross-origin-isolated (SAB for the WASI/Linux
  bridge), so COOP/COEP is already satisfied.
- **virtio-wl device model in JS** — drains the vring SAB, reconstructs Wayland
  frames + buffer vfds, exposes shared regions.
- **`GuestConnectionHandler`** — adapts virtio-wl frames into a Greenfield client
  connection. Reuses Greenfield's `web://` client-side handling almost verbatim; the
  only novelty is "buffer = virtio shared region" instead of a transferred
  `SharedArrayBuffer`/`ImageBitmap`.
- **DOM-windows mapping** — Greenfield's `dom.ts` model
  (`surfaceContentUpdated(surface, {bitmap,width,height})`) but each toplevel maps to a
  **pc yore-window** via `mountWindow`, not a bare `<div>`. Input via
  `session.userShell.actions.pointerMotion/button/key`.
- Lives under `js/linux/wayland/` (new), surfaced through the `linux` app.

### Guest side (vmlinux.wasm + initramfs)

- **Custom `virtio_wasm` transport** (the only arch-specific virtio bit) — vrings in
  shared kernel memory; `notify`/kick = a new host import; used-buffer interrupt = the
  arch's host-callable `raise_interrupt(cpu, irq_nr)` (claim a free irq in 2–63) →
  `vring_interrupt()`. NOT virtio-mmio (no host trap on MMIO register access on this arch).
  Enable `CONFIG_VIRTIO` + the virtio core (arch-independent); dma-direct for vring memory
  on nommu (no IOMMU). Built in the `nix-wasm` repo (kernel.nix patches + config toggles).
- **virtio_wl driver** (`/dev/wl0`) — the real ChromeOS driver, ported.
- **`waylandproxyd` = real Sommelier**, in the initramfs: serves `wayland-0`, accepts a
  client, forwards the Wayland wire both directions through `/dev/wl0`, translates
  `SCM_RIGHTS` shm fds into virtio buffer vfds.
- **stock libwayland-client + xdg-shell + libffi + libm** built for the guest target
  (the SDK sysroot in `~/Code/greenfield/sdk` already builds wayland/xdg-shell; the
  guest also has an in-guest clang/nix toolchain per existing linux-app work).

### Memory model (decision #5)

Every buffer is routed through a **host-visible virtio shared-memory region**. For
wl-eyes's plain `wl_shm` + `/tmp` `mmap(MAP_SHARED)` pool, two routes:

- **Zero-copy, app unmodified:** back the shm filesystem (`/tmp` or a dedicated
  `/dev/shm`) with virtio memory so `wl_shm` pools are host-visible automatically.
- **Easy fallback:** `waylandproxyd` copies each committed frame from the app's private
  mmap into a virtio buffer — one `memcpy`/frame, fine for wl-eyes; revisit for GTK.

The design must **never** read "the global guest SAB at offset X" — that assumption
breaks under per-process `WebAssembly.Memory`.

---

## The unknowns that gate everything

wl-eyes needs three guest-kernel primitives, **unverified** on the wasm nommu port:

1. `AF_UNIX` `SOCK_STREAM` connect between two guest processes (client ↔ proxy).
2. `SCM_RIGHTS` fd-passing over it — Wayland passes an fd for *every* buffer + the keymap.
3. `mmap(MAP_SHARED)` of a `/tmp` file genuinely sharing pages — historically restricted
   on nommu; the scariest one. Under per-process memory this requires explicit shared
   backing (→ virtio region).

These must be proven (and kernel-patched as needed) **before** any virtio/Greenfield
wiring. That is Phase 0.

---

## Phase decomposition

Each phase gets its own spec → plan → implementation cycle. This document specifies
**Phase 0** in implementable detail; Phases 1–4 are outlines, specced when reached.

### Phase 0 — Kernel-primitive spike (THE GATE)  ← next

**Goal:** prove (or kernel-patch into existence) `AF_UNIX` + `SCM_RIGHTS` + nommu
`MAP_SHARED` page-sharing in the guest, with tiny standalone C test programs, before any
virtio or compositor work.

**Test programs** (built for the guest target; run in the `linux` app via Terminal):

- `t_afunix` — parent + child connect over an `AF_UNIX` `SOCK_STREAM` socketpair/listener,
  exchange bytes both directions. **Pass:** bytes round-trip.
- `t_scmrights` — process A creates a pipe/file fd, passes it to process B via `SCM_RIGHTS`
  over AF_UNIX; B reads/writes through the received fd. **Pass:** B operates the fd A made.
- `t_mapshared` — process A `mkstemp`+`ftruncate`+`mmap(MAP_SHARED)` a `/tmp` file, writes a
  sentinel; passes the fd to B via SCM_RIGHTS; B `mmap(MAP_SHARED)` the same fd and reads.
  **Pass:** B sees A's sentinel; a write by B is seen by A (true shared pages, not a copy).
- `t_combined` — A minimal wl-shaped rehearsal: client writes a "frame" into a MAP_SHARED
  pool, passes the fd to the proxy; proxy reads the frame bytes. (Stands in for the host
  read step without virtio yet.)

**Deliverables:**
- A go/no-go report on each primitive.
- Minimal kernel patches (in the linux-wasm source / local build) that make failing
  primitives pass, re-vendored into `vendor/linux-wasm/` as usual.
- A short note on which memory model the passing behavior assumes (single shared linear
  memory today), confirming the virtio-region plan still holds for per-process memory.

**Out of scope for Phase 0:** virtio, waylandproxyd, Greenfield, any rendering.

### Phase 1 — virtio transport + Sommelier + echo host

- **Custom `virtio_wasm` transport** (kick = host import, irq = `raise_interrupt`, vrings in
  shared RAM) + `CONFIG_VIRTIO` core; **port the real `virtio_wl` driver** (`/dev/wl0`).
- **Build real Sommelier** for the guest (virtwl/`wl_shm` path; older version or specific
  config if needed), running as `waylandproxyd` serving `wayland-0`.
- Reimplement the **virtio-wl host device model in JS**; start as a stub that logs/echoes
  Wayland frames and proves a stock libwayland **registry handshake** completes through the
  full guest→host path, and that buffer vfds resolve to host-readable virtio regions.
- **Deliverable:** a trivial `wl_display_connect` + registry roundtrip client completes
  end-to-end through real Sommelier + real virtio_wl (no pixels yet).

### Phase 2 — wire Greenfield, first pixels

- Vendor built Greenfield into `vendor/greenfield/`.
- `GuestConnectionHandler` feeds virtio-wl frames into a Greenfield client connection;
  shm buffer = virtio region.
- DOM-windows mode → map the one wl-eyes toplevel to **one** yore-window;
  `surfaceContentUpdated` → `drawImage` into the window canvas.
- **Deliverable:** wl-eyes renders (static eyes) in a real pc yore-window. **First pixels.**

### Phase 3 — input + lifecycle + multi-window

- Forward pc pointer/keyboard into the surface (eyes track the cursor; xdg `move` drag).
- Surface create/destroy/title ↔ yore-window mount/close/`setTitle`; taskbar; close button →
  `xdg_toplevel.close`; clean teardown.
- Multiple concurrent toplevels → multiple yore-windows.
- **Deliverable:** wl-eyes fully interactive, a first-class pc app; launched from `linux`.

### Phase 4 — build/launch integration + beyond

- How guest Wayland apps are built/shipped (in-guest compile via the existing clang/nix
  toolchain vs. vendored binaries in the initramfs/store) and launched from the Linux app
  UI / Terminal.
- Stretch north-stars: weston demo clients (cairo/pixman) → an unmodified GTK4/Qt app
  (full sysroot; large, future effort), `zwp_linux_dmabuf` if needed for perf.

---

## Cross-repo map

| Where | What changes |
|-------|--------------|
| `~/Code/pc` `js/linux/wayland/` (new) | host: virtio-wl device model, `GuestConnectionHandler`, yore-window mapping; `linux` app wiring |
| `~/Code/pc` `vendor/greenfield/` (new) | vendored built Greenfield compositor (ES modules) |
| `~/Code/pc` `vendor/linux-wasm/` | re-vendored kernel + initramfs (virtio driver, `waylandproxyd`, kernel patches) |
| `~/Code/nix-wasm` (the build harness) | all guest builds via Nix: kernel patches + config (kernel.nix) for AF_UNIX/SCM_RIGHTS/MAP_SHARED + `CONFIG_VIRTIO` + custom `virtio_wasm` transport + ported `virtio_wl` driver; Sommelier build; wl-eyes (`wl-eyes.nix`) + wayland sysroot (`wayland-smoke.nix`) already scaffolded |
| ChromeOS sources (external) | reference/lift: `virtio_wl.c` + `linux/virtwl.h` (kernel), `vm_tools/sommelier`, crosvm `devices/src/virtio/wl.rs` (host-device reference) |
| `~/Code/wl-eyes` | first target; built for the guest target (likely unmodified) |
| `~/Code/greenfield` `sdk/` | reference sysroot recipes (wayland/xdg-shell already built there) |

---

## Validated so far (2026-06-18)

- **Kernel transport feasibility — CONFIRMED.** `arch/wasm` exposes a host-callable
  `raise_interrupt(cpu, irq_nr)` (irqs 2–63 free, working `irq_chip` in `init_IRQ`) plus
  the `trans_cb` host-import kick pattern — exactly the two primitives a custom `virtio_wasm`
  transport needs. virtio-mmio is ruled out (no host trap on MMIO); custom transport is the
  path. This was the main open unknown behind committing Phase 1 to virtio.
- **Client link — CONFIRMED.** `nix-wasm/wayland-smoke.nix` links libwayland-client (raw
  libffi backend resolves `ffi_call` internally); `wl-eyes.nix` cross-builds wl-eyes to
  wasm32. Client toolchain is real and partly proven.
- **Phase 0 primitives — GO (no kernel patches).** `AF_UNIX` (already enabled by the
  resolved defconfig), `SCM_RIGHTS` (first-try), and nommu `MAP_SHARED` — including
  cross-process — all proven via nix-wasm `runtime/node/phase0.mjs` (browser-free
  `bootNode`); six probes pass in one boot. nommu returns the *same* address for an
  identical `MAP_SHARED` (region-dedup = the sharing), so the buffer path rides on
  host-visible virtio regions (decision #5), not same-address dedup. Details:
  `docs/superpowers/specs/2026-06-18-wayland-phase0-findings.md`.

## Risks / open items

- **nommu `MAP_SHARED`** is the single biggest risk (Phase 0 resolves it).
- **Performance** through virtio on a single-CPU nommu guest — fine for wl-eyes/clock;
  unknown for GTK. Measure in Phase 2.
- **virtio_wl is not mainline** — lift the real driver from the ChromeOS kernel; expect
  nommu adaptation. Host device model reimplemented in JS to the same ABI.
- **Sommelier's virtio-gpu drift** — pin a version/config that keeps the lightweight
  virtwl/`wl_shm` path; full virtio-gpu cross-domain is out of scope.
- **Greenfield as a vendored build** — needs a reproducible build recipe captured under
  `.claude/rules/vendoring.md` conventions (like other vendored deps).
- **Coupling to the per-process-memory effort** — mitigated by decision #5; Phase 0 still
  runs against today's single-memory guest.
