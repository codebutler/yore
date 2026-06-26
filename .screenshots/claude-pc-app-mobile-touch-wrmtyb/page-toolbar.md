# Mobile: Page toolbar fits the viewport

**Shows:** The Page (word processor) toolbar on a 390px touch viewport.
Before, `.write-body { min-width: 480px }` (a desktop shrink-to-fit size)
forced the body wider than the fullscreen mobile window, clipping the
right ~90px of every toolbar row. After, the min-width is dropped on
mobile so the body fits and the cb-toolbars wrap — all buttons visible.
**Area:** js/apps/page/
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (clipped at right)</th><th>After (wraps to fit)</th></tr>
<tr>
<td><img src="./page-toolbar-before.png" alt="Page toolbar clipped" width="280"></td>
<td><img src="./page-toolbar-after.png" alt="Page toolbar wrapped to fit" width="280"></td>
</tr>
</table>
