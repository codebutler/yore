# DOOM + ScummVM + TIC-80 — sdk/gui toolkit port (off-thread engines)

**Shows:** The three heavier wasm-engine apps (DOOM runs `PROXY_TO_PTHREAD`;
ScummVM + TIC-80 run in workers) ported off the legacy `template.html` +
`style.css` + DOM path onto the `sdk/gui` toolkit, all-TypeScript. Chrome port
only — the engine glue (`engine.js` / workers / `net.js` / `fs-snapshot.js` /
`pager-bridge.js` / `games.js`) is unchanged behind a `.hostEl()` host + an
`any`-typed `<app>-window.ts` driver.
**Area:** js/apps/doom/, js/apps/scummvm/, js/apps/tic80/
**Used in:** PR (batch 2 of epic #420 wasm-engine cluster) · branch claude/shadowrealm-app-exploration-3jyheq
**Captured:** 2026-07-11

Verified headless (Playwright, `--no-sandbox --use-angle=swiftshader`): each
engine boots + PAINTS, the toolbar/overlay renders, no FATAL console errors, and
open→quit→reopen relaunches cleanly (the off-thread teardown trap). DOOM's
software-rendered canvas reads back non-blank pixels on the main thread; ScummVM
and TIC-80 are worker-owned (transferred) canvases confirmed via screenshot.
DOOM's mode-picker state machine (root → mp → join → back) verified after moving
its click handler onto the `.hostEl()` host.

## DOOM

Before = the mode picker (Single Player / Multi Player). After = single-player
booted into the title screen (canvas paints; picker overlay hides).

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./doom-before.png" width="420" alt="DOOM mode picker (classic)"></td>
<td><img src="./doom-after.png" width="420" alt="DOOM title screen booted (toolkit)"></td>
</tr>
</table>

## ScummVM

Byte-identical launcher GUI (Beneath a Steel Sky / Flight of the Amazon Queen /
Lure of the Temptress) before and after.

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./scummvm-before.png" width="420" alt="ScummVM launcher (classic)"></td>
<td><img src="./scummvm-after.png" width="420" alt="ScummVM launcher (toolkit)"></td>
</tr>
</table>

## TIC-80

Byte-identical console before and after.

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./tic80-before.png" width="420" alt="TIC-80 console (classic)"></td>
<td><img src="./tic80-after.png" width="420" alt="TIC-80 console (toolkit)"></td>
</tr>
</table>
