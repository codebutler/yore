# scripts/linux-demo

Headless end-to-end test for the **Linux/Wasm VFS-over-9P bridge** (ticket #74,
`docs/linux.md`). It boots the vendored `vmlinux.wasm` in headless Chromium and
checks that real Linux (BusyBox) reads files from a JS VFS at `/mnt/pc` over our
`trans_cb` 9P transport.

It exercises the whole stack, nothing stubbed:

```
BusyBox ls  →  v9fs  →  trans_cb.request()            (kernel patch, vendor/linux-wasm/)
            →  wasm_driver_9p_request()                (host import)
            →  js/linux/ninep/host-call.js → ring      (Atomics-blocks the task worker)
            →  js/linux/boot.js: transport.run()        (services the ring, this thread)
            →  js/linux/ninep/server.js (9P2000.L) → vfs.*
```

`index.html` boots via `js/linux/boot.js` over a seeded `MemVfs` (so the test is
self-contained); the real `linux` app passes pc's `js/vfs` instead.

## Run

```sh
cd scripts/linux-demo
bun install                                   # playwright lib
bunx playwright install chromium              # if not already present
PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun run.mjs
```

`run.mjs` spawns the repo's `dev-server.py` (which sets `COOP: same-origin` +
`COEP: require-corp` for `SharedArrayBuffer`), drives the boot, runs
`ls -la /mnt/pc/Home` + `cat /mnt/pc/Home/hello.txt`, and exits non-zero unless
the files come back over 9P. `SHOT=out.png` captures a screenshot; `CHROME_BIN`
overrides the Chromium binary.

> Needs cross-origin isolation (the dev-server provides it) and a Chromium
> Playwright can launch. The kernel artifacts come from `vendor/linux-wasm/`
> (`build.sh` regenerates them — heavy toolchain, see that dir's `SOURCE.md`).
