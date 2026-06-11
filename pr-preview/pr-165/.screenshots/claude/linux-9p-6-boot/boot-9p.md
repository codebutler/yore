# Linux/Wasm booted, reading pc's VFS over 9P

**Shows:** Real Linux 7.0 (BusyBox), booted in headless Chromium via `js/linux/boot.js`, running `ls -la /mnt/pc/Home` and `cat /mnt/pc/Home/hello.txt` — the files come straight out of the JS VFS over our `trans_cb` 9P transport (mount succeeded, no fallback).
**Area:** js/linux/ (boot.js + ninep/), vendor/linux-wasm/, scripts/linux-demo/
**Used in:** PR #101 · ticket #74 V2
**Captured:** 2026-06-09

Produced by `scripts/linux-demo/run.mjs` (headless end-to-end test) against the vendored `vmlinux.wasm` + a seeded MemVfs.

![Linux booting and listing /mnt/pc/Home over 9P](./boot-9p.png)
