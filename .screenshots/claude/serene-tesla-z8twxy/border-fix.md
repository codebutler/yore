# Cluster window borders — union-coverage shared edges

**Shows:** After the fix, shared edges collapse to a single line only where a neighbour actually covers them — computed as a UNION over the whole cluster. The taller right-docked Playlist seams cleanly against the Amp+Viz column (neither alone spans its left edge), and the wider bottom-docked Sequencer keeps its full top border across the over-hang past Viz.
**Area:** js/components/cb-window.js, css/cb-window.css, js/window-actions.js
**Used in:** branch claude/serene-tesla-z8twxy
**Captured:** 2026-06-21

![Amp cluster with clean seams](./border-cluster.png)

<table>
<tr><th>Default equal-width column</th><th>Detached member</th></tr>
<tr>
<td><img src="./border-default.png" alt="Equal-width column, single shared edge"></td>
<td><img src="./border-detached.png" alt="Detached sequencer, full box"></td>
</tr>
</table>
