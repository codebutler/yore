# Machines "New Virtual Machine" gallery — toolkit port

**Shows:** The New Virtual Machine sheet (search + OS tile grid) before and
after the toolkit port. One intentional deviation: the classic used a bare
`<input type="search">`, which leaks Chromium's native search-field
decorations (a spurious cycle/trash glyph pair, visible faintly in the
"before" shot) — the port uses a `type="text"` `Input` widget instead,
matching the project's "never use browser-native chrome" rule. Structural
layout (tile grid, header, footer) is otherwise pixel-identical.
**Area:** js/apps/machines/
**Used in:** PR #430 · epic #420 Wave 2 (machines toolkit port)
**Captured:** 2026-07-09

<table>
<tr><th>Before (classic)</th><th>After (toolkit)</th></tr>
<tr>
<td><img src="./gallery-before.png" width="450" alt="Classic New Virtual Machine gallery"></td>
<td><img src="./gallery-after.png" width="450" alt="Toolkit-ported New Virtual Machine gallery"></td>
</tr>
</table>
