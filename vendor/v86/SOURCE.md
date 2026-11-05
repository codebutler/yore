# v86 (vendored)

x86 PC emulator in WebAssembly/JavaScript. Used by the Machines app
(`js/apps/machines/`) to run OS images in the browser.

- Upstream: https://github.com/copy/v86
- Pinned commit: `2f1346b0e7d88d4cbbbcc05fe15b4e369c3de23f` (master @ 2026-07-05)
- License: BSD-2-Clause (`LICENSE` — see upstream)

## What's vendored

- `libv86.js` — the v86 JavaScript engine, **rebuilt from source** (Closure
  Compiler) with pc's device patches.
- `v86.wasm` — the v86 WebAssembly CPU core, **rebuilt from source** (Rust →
  wasm32) from the same pinned commit. Our patches don't touch the Rust core,
  but both artifacts are built from one commit so the JS↔wasm ABI always
  matches.
- `bios/seabios.bin` — SeaBIOS x86 BIOS blob (unpatched upstream binary).
- `bios/vgabios.bin` — VGA BIOS blob (unpatched upstream binary).

**These are SELF-BUILT artifacts** (like `vendor/doom`, `vendor/wren`,
`vendor/tcpip`) — NOT the pristine `latest` GitHub release. They are rebuilt so
v86 exposes device capabilities the prebuilt bundle can't reach:

- **Configurable virtio-console NAMED ports** (#642) — the stock bundle
  hardcodes port names to `virtio-<n>`, so stock qemu-ga can't bind its
  canonical `/dev/virtio-ports/org.qemu.guest_agent.0` channel. Our patch makes
  the port count + names configurable.
- **Configurable virtio-9p mount tag + MULTIPLE 9p devices** (#643) — the stock
  bundle hardcodes the mount tag to `host9p` and builds one 9p device, so an
  fs9p-rooted guest (Arch) can't also mount pc's VFS. Our patch adds a
  per-device mount tag and distinct PCI slots so multiple virtio-9p devices
  coexist.
- **virtio-vsock device** (#708) — the stock bundle has no vsock device at all.
  Our patch adds `src/virtio_vsock.js` (device id 19, guest cid 3, rx/tx/event
  vqs), registered in `cpu.js` behind a `virtio_vsock: true` starter option. It
  is a DUMB packet pipe — raw vsock packets shuttle over the `virtio-vsock-tx` /
  `virtio-vsock-rx` bus events; the whole STREAM protocol runs host-side in
  pc's `VsockMux` (the same split as the qemu-wasm C device). This gives a guest
  a NIC-independent `/Ctl` desktop-control socket (`pcctl open`, clipboard,
  notify), so it can drive the desktop with networking off.
- **VMware backdoor from ring 3 + PS/2 wake** — real VMware lets user-mode
  code touch I/O ports `0x5658`/`0x5659` even when IOPL/TSS would deny them.
  Stock v86 enforces the privilege check, so the VMware Tools installer fails
  with "should only be installed inside a virtual machine." The same patch also
  calls `ps2.mouse_fake_event()` on every absolute mouse packet (QEMU-style
  packet stuff via a direct device call — not `bus.send`, never a bare PIC
  pulse) so guest `vmmouse` wakes when Machines forwards only `mouse-absolute`.
  See `patches/pc-vmware-backdoor-cpl3.patch`.

See `V86-PATCH.md` for the full story (root cause, the exact JS seams, why the
prebuilt bundle can't reach these), `patches/pc-virtio-devices.patch` (named
virtio-console / multi-9p / vsock), `patches/pc-ne2k-multicast.patch`
(accept ethernet multicast so IPv6 NDP/SLAAC works on the default ne2k NIC),
and `patches/pc-vmware-backdoor-cpl3.patch` (ring-3 VMware backdoor).

OS images are NOT vendored — they are fetched at boot from the v86 author's
image repo (`copy/images` / `i.copy.sh`) via `raw.githubusercontent.com`, which
sends `access-control-allow-origin: *` + `cross-origin-resource-policy:
cross-origin` (COEP-safe). This is the documented remote-content exception,
modeled on `js/apps/wasm4/`.

## Rebuild

The build toolchain is NOT in the default dev container (same as emscripten for
doom/wren) — install it first:

- `rustc` + `cargo` (rustup; the `wasm32-unknown-unknown` target is added
  automatically by the script)
- `clang` (>=15, for `--target=wasm32` — builds softfloat/zstd objects)
- `java` (>=11, for Closure Compiler)
- `wget`, `python3`, `git`

Then, from anywhere:

```bash
bash vendor/v86/build.sh
```

It clones the pinned commit, applies `patches/pc-virtio-devices.patch`,
`patches/pc-ne2k-multicast.patch`, then `patches/pc-vmware-backdoor-cpl3.patch`,
builds `v86.wasm` (cargo) + `libv86.js` (Closure), and copies all four artifacts
into `vendor/v86/`. **Never hand-edit the committed `libv86.js` / `v86.wasm`** —
edit the patches and rebuild.

To bump the upstream commit: change `UPSTREAM_REF` in `build.sh`, re-apply the
patches against the new tree (fix any conflicts, regenerate the patches), and
rebuild.

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs v86
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
