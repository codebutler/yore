# Mobile: Setup wizard fits the viewport

**Shows:** The NSIS-style Setup wizard (here launched by Omnia's disc install)
on a 390px viewport. Its `.setup` had a desktop `min-width: 400px` that clipped
the banner/content off the right edge on a phone. Dropped on mobile so the
wizard fits. Applies to every disc-package install wizard.
**Area:** js/apps/installer/
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./installer-mobile-before.png" alt="Setup wizard clipped" width="280"></td>
<td><img src="./installer-mobile-after.png" alt="Setup wizard fits" width="280"></td>
</tr>
</table>
