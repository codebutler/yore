# Atlas — before/after toolkit port

**Shows:** the Atlas window (default view over the continental US) before and after
porting from the classic template.html/style.css model to the sdk/gui TypeScript
toolkit. The map canvas, colors, toolbar layout, and search field render pixel-
equivalent (a byte-diff shows only sub-4px toolbar-height drift from reusing the
shared `SearchField` widget's fixed recipe instead of the classic's ad hoc
auto-height input — see the PR description).
**Area:** js/apps/atlas/
**Used in:** PR #430 · epic #420 Wave 3 (atlas toolkit port)
**Captured:** 2026-07-09

<table>
<tr><th>Before (classic, ae5ab9c8)</th><th>After (toolkit port)</th></tr>
<tr>
<td><img src="./atlas-port-before.png" width="410" alt="Atlas before: classic template.html/style.css app"></td>
<td><img src="./atlas-port-after.png" width="410" alt="Atlas after: sdk/gui toolkit port"></td>
</tr>
</table>
