# Paint (toolkit)

**Shows:** Paint ported to sdk/gui — the Win95 toolbox (8-tool 2-col grid + 4
size pips), the sunken canvas, the fg/bg swatch stack + 28-color palette, and
the cb-statusbar (tool name + coords + collab chip). Chrome is all toolkit
widgets; the base/preview/cursor canvases + resize handles live in the
`paint-window.ts` DOM driver behind a single `.hostEl()` host. Pixel-identical
to the classic app.
**Area:** js/apps/paint/ (view.ts + paint-window.ts + index.ts + paint-model.ts)
**Used in:** PR (paint port) · #420
**Captured:** 2026-07-10

<table><tr>
<td><b>Before (classic)</b><br><img src="./paint-before.png" width="360"></td>
<td><b>After (toolkit)</b><br><img src="./paint-after.png" width="360"></td>
</tr></table>

**Functional proof** — a pencil stroke drawn on the canvas, the Brush tool
switched via keyboard (highlighted, statusbar "Brush"), and the fg swatch
turned red via a palette left-click; coords track the pointer ("200, 200"):

![Paint drawing a stroke, brush active, red foreground](./paint-drawn.png)
