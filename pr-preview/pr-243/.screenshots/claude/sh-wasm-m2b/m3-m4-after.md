# ash (sh.wasm) M3a / M3b / M4 working

**Shows:** ash (BusyBox v1.36.1, tab 2) with M4 `pwd` returning `/Home`, M3a file redirections (`>`, `>>`), and M3b command substitution (`$(...)`) all working correctly.
**Area:** vendor/busybox/sh.wasm, vendor/busybox/wasi-compat/, vendor/wasi/wasi.mjs, js/apps/terminal/sh-session.js
**Used in:** PR #102 · branch claude/sh-wasm-m2b
**Captured:** 2026-06-10

![ash M3/M4 features working](./m3-m4-after.png)
