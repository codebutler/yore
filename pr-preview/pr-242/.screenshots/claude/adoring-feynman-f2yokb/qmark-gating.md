# `?` shortcut gated to the desktop

**Shows:** before — typing `?` inside the terminal opened the KEYBOARD SHORTCUTS overlay (it fired from anywhere: windows, games, dialogs). After — `?` typed in the terminal reaches the shell (`echo x?y` → `x?y`, no overlay); the overlay now only opens when `?` is pressed from the bare desktop.
**Area:** js/window-shortcuts.js, js/keyboard.js (isTextInput composedPath fix)
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-06-11

<table>
<tr><th>Before (overlay steals ? in terminal)</th><th>After (? reaches the shell)</th></tr>
<tr>
<td><img src="./qmark-gating-before.png" alt="shortcuts overlay opened over the terminal"></td>
<td><img src="./qmark-gating-after.png" alt="echo x?y works, no overlay"></td>
</tr>
</table>
