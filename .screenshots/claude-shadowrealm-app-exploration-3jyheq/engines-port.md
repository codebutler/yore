# Wasm-engine apps ported to the sdk/gui toolkit — Tux Racer, WASM-4, DOSBox

**Shows:** Each engine window booting after the port (before = classic
template.html/style.css build on `origin/main`; after = sdk/gui TypeScript port).
Chrome ports only — the emscripten/WebGL engine glue is unchanged behind a
`.hostEl()` DOM driver.
**Area:** js/apps/tuxracer/, js/apps/wasm4/, js/apps/dosbox/
**Used in:** PR (this branch) · commit see PR body
**Captured:** 2026-07-11

## Tux Racer (WebGL2, vendor/tuxracer/)

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./tuxracer-before.png" width="380" alt="Tux Racer classic"></td>
<td><img src="./tuxracer-after.png" width="380" alt="Tux Racer toolkit"></td>
</tr>
</table>

## WASM-4 (fantasy console, vendor/wasm4/)

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./wasm4-before.png" width="360" alt="WASM-4 classic"></td>
<td><img src="./wasm4-after.png" width="360" alt="WASM-4 toolkit"></td>
</tr>
</table>

Cart thumbnails 404 offline in the sandbox (colored fallback tiles remain,
identical on both revs). Search filter verified live: 143 tiles → 2 on "snake".

## DOSBox (js-dos 6.22 wasm, vendor/dosbox/)

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./dosbox-before.png" width="380" alt="DOSBox classic"></td>
<td><img src="./dosbox-after.png" width="380" alt="DOSBox toolkit"></td>
</tr>
</table>

All three boot + paint, relaunch (open→quit→reopen) cleanly, no fatal console
errors. Verified headless via Playwright against the running dev server.
