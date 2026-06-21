# Paint canvas resize no longer leaves stale scrollbars

**Shows:** Before/after a shrink-resize of the Paint canvas. Before, the wrap keeps showing horizontal + vertical scrollbars for a region far larger than the now-small canvas; after, the scroll region tracks the canvas and the scrollbars disappear.
**Area:** js/apps/paint/ (style.css, index.js)
**Used in:** PR (canvas resize scrollbar fix)
**Captured:** 2026-06-21

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./resize-scrollbars-before.png" alt="Stale scrollbars after shrink"></td>
<td><img src="./resize-scrollbars-after.png" alt="No scrollbars, region tracks canvas"></td>
</tr>
</table>
