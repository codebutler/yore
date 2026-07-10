# Beacon headline rows — Box hand-roll → ListRow

**Shows:** the beacon headline list (rest state and hover state), before and
after replacing the hand-rolled `Box` row recipe with the shared `ListRow`
widget.
**Area:** js/apps/beacon/view.ts (feed rows)
**Used in:** PR #430 · epic #420 Wave 2c (ListRow)
**Captured:** 2026-07-09

## Rest state

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./rows-before.png" width="360"></td>
<td><img src="./rows-after.png" width="360"></td>
</tr>
</table>

## Hover state (third row)

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./rows-hover-before.png" width="360"></td>
<td><img src="./rows-hover-after.png" width="360"></td>
</tr>
</table>

Visible differences are the intentional normalization onto the canonical
`ListRow` recipe (row padY 8→6, gap 6→8, hover wash fg(0.06)→accent(0.1),
borderBottom fg(0.1)→accent(0.15)) — see the PR description's normalization
ledger. Content, row order, unread/read styling, and click-to-open behavior
are unchanged (verified identical against the pre-retrofit revision).
