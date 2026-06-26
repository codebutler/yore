# Mobile: sticky notes clamp to the viewport

**Shows:** The desktop welcome sticky on a 390px touch viewport. Before, the
note kept its desktop seed geometry (a fixed x-offset + desktop width), so it
hung ~80px off the right edge and clipped its text. After, the note's DISPLAY
geometry is clamped to fit the viewport (width capped, x pulled back inside).
Geometry is not persisted on mobile, so the clamp never overwrites the note's
real desktop pose.
**Area:** js/apps/stickies/
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (hangs off right)</th><th>After (clamped to fit)</th></tr>
<tr>
<td><img src="./stickies-mobile-before.png" alt="Sticky clipped off right edge" width="280"></td>
<td><img src="./stickies-mobile-after.png" alt="Sticky clamped to viewport" width="280"></td>
</tr>
</table>
