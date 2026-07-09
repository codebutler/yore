# Stickies — classic vs. sdk/gui toolkit port

**Shows:** The seeded "Welcome" sticky, ACTIVE state (titlebar stripe +
close button visible — the animated titlebar-zone offset). Before =
classic template.html/style.css app (pre-port rev 6bd39c5b); After = the
sdk/gui toolkit port (this branch). Pixel-diffed with pixelmatch
(threshold 0.1): **0 differing pixels** across the full 900×700 capture.
**Area:** js/apps/stickies/
**Used in:** epic #420 Wave 1b · commit 496e70d6
**Captured:** 2026-07-09

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./stickies-before.png" width="450" alt="Stickies classic app, active welcome note"></td>
<td><img src="./stickies-after.png" width="450" alt="Stickies toolkit port, active welcome note"></td>
</tr>
</table>

## New UI — the color-picker menu (Pink selected)

**Shows:** Right-click context menu color swatches; the sticky repainted
pink (paper/ink/accent all flip via the dual-adopted custom properties).

![Sticky recolored to pink via the right-click context menu](./stickies-pink.png)
