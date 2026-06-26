# Mobile: hover tooltip no longer sticks open

**Shows:** The Sheet window chrome on an iPhone-emulated touch viewport. Before,
a stale `.cb-tooltip` ("Start menu") triggered during a touch interaction stuck
open at top-left, covering the cell-reference box and the Bold button. After,
tooltips are suppressed on touch and the toolbar is clean (the "A1" cell ref and
Bold button are visible/usable). This affected every app's chrome on mobile.
**Area:** js/tooltip.js
**Used in:** PR (mobile touch fixes) · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./tooltip-mobile-before.png" alt="Stuck Start menu tooltip covering toolbar" width="380"></td>
<td><img src="./tooltip-mobile-after.png" alt="Clean toolbar, no stuck tooltip" width="380"></td>
</tr>
</table>
