# Linux reading pc's REAL VFS over 9P

**Shows:** `openLinuxSession()` (the Linux app's backend) booted over pc's actual `js/vfs`. `ls /mnt/pc` lists the real mount tree (Apps/Home/Network/System); a file written with `vfs.write("/Home/pc-9p-proof.txt")` is read back from inside Linux with `cat` — round-tripping the live IndexedDB VFS over our `trans_cb` 9P transport.
**Area:** js/linux/session.js + boot.js, js/vfs/
**Used in:** PR #102 · ticket #74 V2
**Captured:** 2026-06-09

Produced by `scripts/linux-demo/realvfs.html` (headless Chromium).

![Linux ls/cat against the real pc VFS at /mnt/pc](./realvfs.png)
