# Mobile: Start-menu categories drill in instead of launching Filer

**Shows:** Tapping a Start-menu category ("Games") on a touch device.
Before, the tap fell through to the folder's `activate` (open-in-Filer),
so a Filer window opened at `/Apps/Games` instead of navigating the menu.
After, the tap drills into the submenu (full-screen with a "‹ Games" back
row); leaf taps still launch the app and close the menu. Multi-level
drill-down (Games → Beta → Arkanoid…) works.
**Area:** js/taskbar/start-menu.js
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (tap opens Filer)</th><th>After (drills into submenu)</th></tr>
<tr>
<td><img src="./startmenu-mobile-before.png" alt="Filer opened on category tap" width="280"></td>
<td><img src="./startmenu-mobile-after.png" alt="Submenu drill-in on category tap" width="280"></td>
</tr>
</table>

Multi-level drill-down:

![drill-down](./startmenu-mobile-drilldown.png)
