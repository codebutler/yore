# Mobile: Surf hides the server sidebar by default

**Shows:** Surf on a 390px viewport. Before, the 168px server sidebar showed
by default, crowding the address bar down to a sliver and squeezing the page.
After, the sidebar defaults to hidden on mobile (no stored preference), so the
address bar and page get the full width; the globe toggle still reveals the
sidebar on demand. A stored preference (from the toggle) still wins.
**Area:** js/apps/surf/
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (sidebar crowds URL bar)</th><th>After (full-width address bar)</th></tr>
<tr>
<td><img src="./surf-mobile-before.png" alt="Surf sidebar crowding" width="280"></td>
<td><img src="./surf-mobile-after.png" alt="Surf full-width" width="280"></td>
</tr>
</table>
