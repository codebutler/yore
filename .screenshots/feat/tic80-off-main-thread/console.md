# TIC-80 console running off the main thread

**Shows:** TIC-80's console booting in a cb-window — the prebuilt wasm runs inside a Web Worker (single-threaded, no PROXY_TO_PTHREAD), WebGL-rendering to a transferred OffscreenCanvas. The four bundled freeware carts are auto-seeded into its filesystem (`dir` lists them).
**Area:** js/apps/tic80/ (off-the-main-thread worker port, #280)
**Used in:** PR (off-thread TIC-80, #280)
**Captured:** 2026-06-25

![TIC-80 console in a cb-window](./console.png)
