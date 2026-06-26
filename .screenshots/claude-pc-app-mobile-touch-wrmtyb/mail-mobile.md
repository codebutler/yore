# Mobile: Mail collapses to a single-column stack

**Shows:** Mail on a 390px touch viewport. Before, the desktop 3-pane row
(folders | list | preview) was crammed side-by-side — folders squeezed to a
narrow left column, the message-list table clipped (Subject cut off), preview
tiny. The mobile override tried to collapse it with `grid-template-*`, but
`.mail-main` is `display:flex` (not grid), so the rule was inert. After,
`.mail-main` becomes a vertical flex stack: folders are a horizontal scroll
row on top, then the message list, then the preview — all fitting the width.
**Area:** js/apps/mail/
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (3-pane cram)</th><th>After (stacked)</th></tr>
<tr>
<td><img src="./mail-mobile-before.png" alt="Mail 3-pane crammed" width="280"></td>
<td><img src="./mail-mobile-after.png" alt="Mail stacked single column" width="280"></td>
</tr>
</table>
