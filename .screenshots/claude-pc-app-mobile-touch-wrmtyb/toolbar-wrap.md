# Mobile: cb-toolbars wrap (systemic) — fixes clipped buttons

**Shows:** Slide on a 390px viewport (representative). The intended
"toolbars wrap on mobile" rule was `html.mobile cb-toolbar`, but app
toolbars live in the window's shadow root where `html.mobile` can't reach,
so the rule was dead — toolbars stayed `nowrap` and clipped buttons off the
right edge (Slide's Present/Play were entirely off-screen and unreachable;
Viewer similar). Adding a `:host([mobile]) cb-toolbar` variant (cb-window.css
is adopted into every app root) makes toolbars wrap in-app. Apps that
hardcoded their own flex-wrap (Page) were already fine.
**Area:** css/cb-window.css (shared)
**Used in:** PR #341 · branch claude/pc-app-mobile-touch-wrmtyb
**Captured:** 2026-06-26

<table>
<tr><th>Before (Present/Play clipped off-screen)</th><th>After (wraps; all reachable)</th></tr>
<tr>
<td><img src="./toolbar-wrap-before.png" alt="Slide toolbar nowrap, buttons clipped" width="280"></td>
<td><img src="./toolbar-wrap-after.png" alt="Slide toolbar wrapped" width="280"></td>
</tr>
</table>
