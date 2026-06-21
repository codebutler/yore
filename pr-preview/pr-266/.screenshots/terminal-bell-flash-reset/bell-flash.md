# Terminal visual bell: stuck-bright fix

**Shows:** Terminal pane state ~0.6s after a bell (BEL). Before: the `term-bell-flash` overlay's animation reverts to its base `opacity:1`, leaving the pane permanently tinted. After: the overlay holds its final keyframe (`opacity:0`) and the pane returns to the normal background.
**Area:** js/apps/terminal/style.css (visual bell `::after` overlay)
**Used in:** PR (terminal-bell-flash-reset) · commit pending
**Captured:** 2026-06-20

<table>
<tr><th>Before (stuck bright — bug)</th><th>After (resets — fixed)</th></tr>
<tr>
<td><img src="./bell-before-stuck.png" alt="terminal pane stays tinted after bell"></td>
<td><img src="./bell-after-reset.png" alt="terminal pane back to normal after bell"></td>
</tr>
</table>
