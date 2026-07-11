# Hearts + Solitaire — sdk/gui toolkit port

**Shows:** Before (classic template.html/style.css) vs after (sdk/gui toolkit,
TypeScript) for both card games. The chrome (menu strip, game/undo/stats/mute
buttons) is now toolkit widgets; the felt board + all card DOM + drag-and-drop
stays in the unchanged card-engine + game modules, hosted behind a `.hostEl()`
box owned by an `any`-typed `<app>-window.ts` driver (same seam as cam/burst).
**Card deals are RNG, so before/after are NOT pixel-identical — eyeball the
structural fidelity (menu strip, pile/foundation/tableau layout, score panel).**

**Area:** js/apps/hearts/, js/apps/solitaire/
**Used in:** PR (games cluster, epic #420 task #75)
**Captured:** 2026-07-11

## Hearts

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./hearts-before.png" width="440" alt="Classic Hearts"></td>
<td><img src="./hearts-after.png" width="440" alt="Toolkit Hearts"></td>
</tr>
</table>

## Solitaire (Klondike)

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./solitaire-before.png" width="440" alt="Classic Solitaire"></td>
<td><img src="./solitaire-after.png" width="440" alt="Toolkit Solitaire"></td>
</tr>
</table>

## Solitaire — Spider variant + difficulty selector + lifetime-stats popover

![Spider with 1-Suit difficulty button and the stats popover](./solitaire-spider-stats.png)
