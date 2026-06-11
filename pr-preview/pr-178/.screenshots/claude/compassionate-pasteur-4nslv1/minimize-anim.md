# Minimize animation — fade-then-shrink vs. scale-with-contents

**Shows:** A mid-minimize frame (~120ms in) of the Calc window. Before (main): contents faded to blank, frame still at rest. After (v2 backport): the whole window — titlebar + body visible — scales non-uniformly toward its task button.
**Area:** js/window-actions.js (animateToTarget / animateFromTarget)
**Used in:** PR #178 · commit 7befc688
**Captured:** 2026-06-11

<table>
<tr><th>Before (main)</th><th>After (v2 backport)</th></tr>
<tr>
<td><img src="./minimize-before.png" alt="Before: faded blank frame at rest position"></td>
<td><img src="./minimize-after.png" alt="After: full window contents scaling into the task button"></td>
</tr>
</table>
