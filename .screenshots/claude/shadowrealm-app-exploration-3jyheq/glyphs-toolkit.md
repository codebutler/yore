# Glyphs on the sdk/gui toolkit (before/after)

**Shows:** The icon browser before (DOM/template app) and after (DOM-free toolkit port) — sidebar sets with counts, filter box, 2388-tile lazy grid, statusbar. Layout and look preserved; lazy hydration now releases scrolled-away tiles.
**Area:** js/apps/glyphs/ (view.ts on sdk/gui), sdk/gui/toolkit.ts (Sidebar/Link/Img/viewportHydrator)
**Used in:** PR #391
**Captured:** 2026-07-02

<table><tr><th>before</th><th>after</th></tr>
<tr><td><img src="./glyphs-before.png" width="420"></td><td><img src="./glyphs-toolkit.png" width="420"></td></tr></table>
