# In-browser TS/TSX pipeline — app boots under the transpiling service worker

**Shows:** pc desktop + Calc, booted with the new sucrase service worker controlling the page. The all-`.js` v1 tree behaves identically; the SW only intercepts `.ts`/`.tsx` GETs.
**Area:** sw.js, vendor/sucrase/, js/system/transpile.ts, js/main.js (SW registration → `type: "module"`)
**Used in:** PR (#168) · branch v2-extract-ts-pipeline
**Captured:** 2026-06-20

Headless-Chromium verification (SW controlling the page):
- `--cursor`/boot unaffected; app opens normally, **zero** page or console errors.
- A `.ts` fixture fetched through the SW comes back **type-stripped** JS (`: number` gone, body preserved).
- `import('/js/_sw_smoke_ok.ts')` evaluates → exported `v === 42`.
- A deliberately-broken `.ts` throws a **valid module** whose message carries path + line: `[transpile] /js/_sw_smoke_bad.ts: … Unexpected token (1:31)` (instead of an opaque "Failed to load module script").
- All four CI gates green (lint / format / typecheck / 699 tests).

![pc desktop with Calc open, booted under the transpiling service worker](./sw-boot.png)
