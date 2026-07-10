# Cam (toolkit)

**Shows:** The webcam app ported to sdk/gui — Toolbar (filter menu-button `ASCII ⌄`, SNAP, DETAIL slider) over the live feed (Chromium synthetic camera through the ASCII filter), cb-statusbar showing `807×429 · 19fps`. The `<canvas>`/`<video>`/overlay + getUserMedia + render loop live in the `cam-window.ts` driver via `.hostEl()`.
**Area:** js/apps/cam/ (view.ts + cam-window.ts + index.ts)
**Used in:** PR (cam port)
**Captured:** 2026-07-10

<table><tr>
<td><b>Before (classic)</b><br><img src="./cam-before.png" width="360"></td>
<td><b>After (toolkit)</b><br><img src="./cam-after.png" width="360"></td>
</tr></table>
