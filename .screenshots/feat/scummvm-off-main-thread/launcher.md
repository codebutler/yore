# ScummVM launcher running off the main thread

**Shows:** ScummVM's launcher GUI in a cb-window, with the three bundled freeware games (Beneath a Steel Sky, Flight of the Amazon Queen, Lure of the Temptress). The wasm runs entirely inside a Web Worker — single-threaded ASYNCIFY build, NOT PROXY_TO_PTHREAD — rendering to a transferred OffscreenCanvas.
**Area:** js/apps/scummvm/ + vendor/scummvm/ (off-the-main-thread worker build, #280)
**Used in:** PR (off-thread ScummVM, #280)
**Captured:** 2026-06-25

![ScummVM launcher in a cb-window with three games listed](./launcher.png)
