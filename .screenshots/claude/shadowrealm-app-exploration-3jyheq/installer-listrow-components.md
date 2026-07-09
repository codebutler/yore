# Installer Choose Components — ListRow retrofit

**Shows:** the Setup wizard's Choose Components page, before (hand-rolled
`FieldLabel`-as-row-container) and after (canonical `ListRow`), plus the new
hover-wash state the canonical row adds.
**Area:** js/apps/installer/view.ts (componentsPage)
**Used in:** PR #430 · epic #420 Wave 2c (ListRow)
**Captured:** 2026-07-09

<table>
<tr><th>Before (FieldLabel row)</th><th>After (ListRow)</th></tr>
<tr>
<td><img src="./components-before.png" alt="Before: component rows on a hand-rolled FieldLabel container, 4px/6px padding, no hover wash" width="380"></td>
<td><img src="./components-after.png" alt="After: component rows on ListRow, 6px/10px padding" width="380"></td>
</tr>
</table>

![After: hovering the unlocked "Omnia Extras" row shows the canonical accent(0.1) hover wash, absent before](./installer-listrow-components-hover.png)
