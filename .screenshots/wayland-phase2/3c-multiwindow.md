# 3c — Multi-window: one window (guest proxy is single-client)

**Shows:** Two `wl-eyes` processes launched in ONE guest boot, but only ONE
cb-window appears. The pc/compositor side is multi-window-ready: surfaces are
keyed `instanceKey: "<clientId>:<surfaceId>"`, so distinct surfaces map to
independent cb-windows with their own canvas + input wiring. The BLOCKER is in
the guest: the vendored `waylandproxyd` (built in the `nix-wasm` repo) accepts
only the FIRST client — the second `wl-eyes` reports `wl-eyes: missing globals`
and never produces a surface, because all clients funnel through a single
`virtio_wl` ctx (one Greenfield client connection, shared per-client object-id
space). Fixing it = a new `virtio_wl` ctx per accepted client in waylandproxyd
(a nix-wasm change), not a pc change.
**Area:** js/linux/wayland-compositor.js (mapping ready) · blocker in nix-wasm waylandproxyd
**Used in:** Phase 3 / 3c · commit c65af54c
**Captured:** 2026-06-19

![one wl-eyes window despite two launches](./3c-multiwindow.png)
