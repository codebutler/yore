# Phase 2 / 2c — guest wl-eyes in a pc cb-window

**Shows:** The guest Linux Wayland client `wl-eyes` mapped to a real pc cb-window
(title "WAYLAND", sized 360×220 — the client's native buffer size). The full
stack is live: guest wl-eyes → waylandproxyd → virtio_wl → JS wl-device → SAB
bridge → Greenfield → surfaceCreated → cb-window. The canvas is currently blank:
the shm pixel transport is proven (the host's main-thread view of the guest's shm
buffer contains the exact painted pixels — `0xff252a34`, wl-eyes's background),
but Greenfield's XRGB8888 buffer→ImageBitmap conversion yields a black bitmap
despite the correct underlying memory (the remaining gap — see the report).
**Area:** js/linux/ (wayland-compositor.js, kernel-service.js), vendor/linux-wasm/runtime/ (wl-device, boot, kernel-host, kernel-worker), nix-wasm kernel virtio_wl.c + waylandproxyd.c
**Used in:** PR (pending) · commit (pending)
**Captured:** 2026-06-18

![guest wl-eyes mapped to a cb-window (360×220), canvas blank pending Greenfield bitmap fix](./2c-guest-wl-eyes.png)
