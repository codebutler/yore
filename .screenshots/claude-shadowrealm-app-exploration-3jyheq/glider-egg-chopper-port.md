# Glider + Egg + Chopper — sdk/gui toolkit port (the FINAL legacy apps)

**Shows:** Before/after of the three last template.html+style.css apps ported to the sdk/gui TypeScript toolkit. Pixel-identical after the port. With this PR `js/apps/` is fully toolkit-native — no `template.html`/`style.css` remain.
**Area:** js/apps/glider/, js/apps/egg/, js/apps/chopper/
**Used in:** PR (issue #77, epic #420) · branch claude/shadowrealm-app-exploration-3jyheq
**Captured:** 2026-07-11

Each app is a DOM-free `index.ts` (toolkitApp) + `view.ts` (Window + one `.hostEl()` host) + an `any`-typed `<app>-window.ts` DOM driver owning the canvas/HUD + rAF loop + input, adopting the classic style.css into the shadow. The game/sim/render/net `.js` modules are imported unchanged.

## Glider (1-bit house-traversal)
<table>
<tr><td><b>Before (classic)</b></td><td><b>After (toolkit)</b></td></tr>
<tr>
<td><img src="./glider-before.png" width="480" alt="Glider before"></td>
<td><img src="./glider-after.png" width="480" alt="Glider after"></td>
</tr>
</table>

## Egg (tray-resident virtual pet)
<table>
<tr><td><b>Before (classic)</b></td><td><b>After (toolkit)</b></td></tr>
<tr>
<td><img src="./egg-before.png" width="480" alt="Egg before"></td>
<td><img src="./egg-after.png" width="480" alt="Egg after"></td>
</tr>
</table>

## Chopper (Armor Alley homage, single + P2P)
<table>
<tr><td><b>Before (classic)</b></td><td><b>After (toolkit)</b></td></tr>
<tr>
<td><img src="./chopper-before.png" width="480" alt="Chopper before"></td>
<td><img src="./chopper-after.png" width="480" alt="Chopper after"></td>
</tr>
</table>
