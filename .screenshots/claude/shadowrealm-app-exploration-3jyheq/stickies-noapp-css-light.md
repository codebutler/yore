# Stickies with zero app CSS

**Shows:** the paper look fully intact after deleting stickies/style.css — inactive quiet chrome (no titlebar/resize), ruled lines, paper/ink palette; active pink sticky with the compact striped titlebar + centered pill; the dark-mode color menu with inline swatch chips (menu.js's new swatch field). Chrome rides the generic cb-window[skin="paper"] system skin; the palette is TS data applied as inline custom properties.
**Area:** js/apps/stickies/ + css/cb-window.css + js/menu.js
**Used in:** PR #430 · commit c39bb3ab
**Captured:** 2026-07-10

<table><tr><th>Inactive (light)</th><th>Active pink</th><th>Menu (dark)</th></tr>
<tr><td><img src="./stickies-noapp-css-light.png" alt="inactive light"></td><td><img src="./stickies-noapp-css-active.png" alt="active pink"></td><td><img src="./stickies-noapp-css-dark-menu.png" alt="dark menu"></td></tr></table>
