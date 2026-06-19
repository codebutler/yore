# Phase 2 / 2c — guest wl-eyes → first pixels

**Shows:** The native guest-Linux **wl-eyes** client (a real wasm32 Linux process) rendered as pixels in a pc cb-window titled "WAYLAND" — two eyes — through the full stack: guest libwayland → `waylandproxyd` → `/dev/wl0` (real `virtio_wl`) → `virtio_wasm` transport → SAB-futex worker↔main bridge → Greenfield compositor → `surfaceContentUpdated` → cb-window `<canvas>`. Canvas = 360×220, all 79200 pixels painted (non-blank).
**Area:** pc `js/linux/wayland-compositor.js` + `vendor/{greenfield,linux-wasm}/`; nix-wasm `virtio_wl` + `waylandproxyd`.
**Used in:** Phase 2 2c · branch `wayland-phase2` · nix-wasm fix `a41eb97`
**Captured:** 2026-06-19

![guest wl-eyes in a pc cb-window](./2c-guest-wl-eyes-win.png)

The earlier black-canvas bug was a NOMMU `MAP_SHARED` inode-alias: all virtwl vfds shared the single global anon inode, so the 2nd shm pool's mmap aliased the 1st pool's address and the host read zeros. Fixed by `anon_inode_create_getfd(…, NULL)` per vfd. Proof in this run: the two pools now map to distinct addresses (`0x17480000`, `0x10b80000`) and **both** resync to the painted bytes `0xff252a34` (previously the 2nd stayed `0x00000000`).
