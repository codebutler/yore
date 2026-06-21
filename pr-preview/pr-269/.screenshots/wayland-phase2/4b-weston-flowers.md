# weston-flowers — Phase 4b render (the flower paints)

**Shows:** The real upstream `weston-flowers` (weston toytoolkit + image-surface
cairo, cross-built to wasm32) rendering its animated flower in a pc cb-window.
The guest client boots, connects through `waylandproxyd`, completes the
`wl_display`/`wl_registry` handshake, binds `wl_seat` → `wl_keyboard` (the
keymap fd is now delivered host→guest without crashing), allocates its `wl_shm`
buffers, and cairo draws the pink six-petal flower — composited by Greenfield
and painted into the window's `<canvas>` (200×200, 15293 non-zero pixels).

This replaces the earlier BSOD screenshot. Two blockers were fixed:

1. **Server→client keymap fd (M1).** Greenfield's `_Keyboard.sendKeymap` calls
   `client.userData.inputOutput.mkstempMmap(blob)` to allocate the xkb keymap
   fd. Guest clients now get a `userData.inputOutput` whose `mkstempMmap` returns
   a carrier; `onFlush` lifts the keymap bytes out and the worker materializes a
   host→guest virtio_wl vfd (VFD_NEW with the host id bit + a VFD_RECV carrying
   it), which `waylandproxyd` forwards to the client over SCM_RIGHTS. The client
   mmaps it (fails gracefully — no host backing on this NOMMU port — and
   weston-flowers never uses the keyboard, so it closes the fd and proceeds).
2. **Spurious "Can't grow pool" (M2).** Greenfield's `Shm.createPool` used the
   backing fd's `byteLength`, but the guest shm fd is page-rounded larger than
   the wire-declared pool size, so a legitimate `wl_shm_pool.resize` tripped a
   bogus protocol error that disconnected the client. `createPool` now clamps the
   mapping to the declared `size` (vendored greenfield rebuilt from a patched
   `src/Shm.ts`).

**Area:** js/linux/wayland-compositor.js, vendor/linux-wasm/runtime/{boot.js,
kernel-worker.js,virtio/wl-device.js}, vendor/greenfield/ (Shm.ts patch)
**Used in:** Phase 4b · commit (see PR)
**Captured:** 2026-06-19

![weston-flowers flower rendered in a pc cb-window](./4b-weston-flowers.png)
