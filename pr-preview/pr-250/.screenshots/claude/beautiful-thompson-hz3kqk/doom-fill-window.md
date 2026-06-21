# DOOM fills its window again (viewport-clamp fix)

**Shows:** Before/after of the DOOM render after the browser window is shrunk and restored mid-game. Before: the engine clamps to 320×240 logical and renders in the bottom-left quarter of the 640×480 canvas, never recovering. After: the frame fills the whole window in every case (small-viewport boot, mid-game browser resize, dpr=2).
**Area:** js/apps/doom/engine.js
**Used in:** PR (doom viewport fix) · commit (see branch)
**Captured:** 2026-06-11

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img alt="DOOM quarter-rendered in bottom-left of its window" src="./doom-before-fix.png"></td>
<td><img alt="DOOM filling the entire window" src="./doom-after-fix.png"></td>
</tr>
</table>
