# Mobile: media apps drop desktop min-width

**Shows:** Groove (drum sequencer) on a 390px viewport, representative of the
media min-width fixes (cam, groove, flick). The desktop min-width forced the
app wider than the phone and clipped content off the right with no way to
reach it. Dropping min-width on mobile lets the body fit; Groove's 16-step
grid (overflow:auto) now scrolls horizontally so every step is reachable,
Cam's chrome fits, and Flick's transport bar fits.
**Area:** js/apps/cam, js/apps/groove, js/apps/flick
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (clipped, steps unreachable)</th><th>After (fits; grid scrolls)</th></tr>
<tr>
<td><img src="./media-minwidth-before.png" alt="Groove grid clipped" width="280"></td>
<td><img src="./media-minwidth-after.png" alt="Groove grid scrollable" width="280"></td>
</tr>
</table>
