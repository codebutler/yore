# Cluster window borders — width-mismatch & detach fixes

**Shows:** Three border states for a cluster member after the fixes — (1) equal-width column keeps a single clean shared edge, (2) a wider docked child keeps its full top border instead of leaving the over-hang borderless, (3) a detached member regains its full box.
**Area:** js/components/cb-window.js, css/cb-window.css
**Used in:** branch claude/serene-tesla-z8twxy
**Captured:** 2026-06-21

<table>
<tr><th>Wider child (was: top-border gap)</th><th>Default equal-width</th><th>Detached</th></tr>
<tr>
<td><img src="./border-cluster.png" alt="Wider sequencer, full top border"></td>
<td><img src="./border-default.png" alt="Equal-width column, single shared edge"></td>
<td><img src="./border-detached.png" alt="Detached sequencer, full box"></td>
</tr>
</table>
