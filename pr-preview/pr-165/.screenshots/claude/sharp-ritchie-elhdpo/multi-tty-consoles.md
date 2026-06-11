# Linux multi-tty — headless 3-console independence test

**Shows:** `scripts/linux-demo/multitty.html` — one kernel, three hvc consoles, one shell each. The `multitty.mjs` harness sends a distinct marker + `tty` to each console and asserts each marker appears ONLY in its own console (independent shells over the `vtermno` routing: kernel hvc_wasm → runtime → `boot.js` `console(n)`).
**Area:** scripts/linux-demo/, js/linux/ (kernel-service + boot)
**Used in:** PR #105 · ticket #74 §13.1
**Captured:** 2026-06-10

![Three independent hvc consoles on one kernel](./multi-tty-consoles.png)
