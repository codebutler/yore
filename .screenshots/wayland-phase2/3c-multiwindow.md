# 3c — Multi-window: two wl-eyes → two cb-windows

**Shows:** Two `wl-eyes` processes launched in ONE guest boot
(`wl-eyes & wl-eyes &`), each now mapped to its OWN cb-window (two "WAYLAND"
windows + two taskbar buttons, each painting eyes). This is the multi-client
slice landing: `waylandproxyd` now accepts N concurrent client connections on
`wayland-0` and hands each its OWN `VIRTWL_IOCTL_NEW_CTX` (a distinct virtwl
ctx fd → a distinct host Greenfield client via
`session.display.createClient(id)`). The guest log shows client 1 on
`ctx_fd=7` and client 2 accepted into `slot=1` on `ctx_fd=11`; each ctx's shm
pool mirrors are tracked per-client, and host→guest RECV on a ctx fd routes
back to the matching socket. pc's surface→window keying
(`instanceKey: "<clientId>:<surfaceId>"`) Just Worked once two clients existed
— both canvases paint (360×220, ~79200 non-zero px each), and closing one
window drops the count from 2→1 (3b lifecycle still holds).

This replaces the earlier single-client placeholder: the blocker called out
there (all clients funneling through one ctx → second `wl-eyes: missing
globals`) is fixed by the per-client ctx in `nix-wasm`'s `waylandproxyd.c`.
**Area:** nix-wasm `userspace/waylandproxyd.c` (per-client ctx) · js/linux/wayland-compositor.js (mapping, already ready)
**Used in:** Phase 3 / 3c
**Captured:** 2026-06-19

![two wl-eyes windows, each painting eyes](./3c-multiwindow.png)
