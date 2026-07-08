# Tip of the Day loads clean after the SW-controller race fix

**Shows:** Fresh boot with the SW's `sw.js` + `vendor/sucrase/sucrase.mjs` fetches
artificially delayed 2.5s (the exact condition that exposed the race) — the
"Tip of the Day" startup item (`js/apps/tips/`, a `.ts` toolkit app) opens with
zero console errors. Under the pre-fix code, the same setup reproduced the
reported bug exactly: `Failed to load module script: … MIME type of
"video/mp2t"` + `[startup] failed to open /Home/Library/Startup/Tips
TypeError: Failed to fetch dynamically imported module`.
**Area:** js/main.js (service-worker registration / boot sequencing)
**Used in:** branch claude/mime-type-module-errors-dixyov
**Captured:** 2026-07-08

![Desktop booted with the Tip of the Day window open, no console errors](./boot-fixed.png)
