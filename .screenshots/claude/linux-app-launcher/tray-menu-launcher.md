# Linux tray menu — guest app launcher (Applications submenu)

**Shows:** before/after of the Linux tray icon menu, plus the populated
Applications submenu (fixture data — the real list arrives with the nix-wasm
games-tier image republish).
**Area:** js/apps/linux/ · js/linux/desktop-entries.js · js/packages/linux-channel.js
**Used in:** PR (linux app launcher) · commit caf0be9
**Captured:** 2026-07-11

<table>
<tr><th>Before</th><th>After (pre-boot state)</th></tr>
<tr>
<td><img src="./tray-menu-before.png" alt="tray menu before: New Terminal / Shut Down"></td>
<td><img src="./tray-menu-after.png" alt="tray menu after: Applications submenu with boot placeholder"></td>
</tr>
</table>

Populated (openMenu driven directly with the tray's item shape + fixture apps):

![populated Applications submenu](./tray-menu-populated.png)
