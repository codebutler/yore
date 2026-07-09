# Omnia result rows: hand-rolled Box recipe → ListRow

**Shows:** Synthetic 3-row harness (short/long-ellipsized/short labels, middle
row selected) built from the exact row-construction code at
`js/apps/omnia/view.ts:280-297`, before and after the `ListRow` swap. The real
omnia corpus disc isn't installable offline in this sandbox, so the harness
mounts the identical widget-construction call verbatim from each git rev
against that rev's `sdk/gui/toolkit.ts` (4x nearest-neighbor zoom for
legibility).

**Area:** js/apps/omnia/view.ts (result-list rows only — dom-host/reader-host
and the scope segmented control are untouched, per this wave's scope).

**Used in:** PR #430 · epic #420 Wave 2c (ListRow)

**Captured:** 2026-07-09

<table>
<tr><th>Before (hand-rolled Box)</th><th>After (ListRow)</th></tr>
<tr>
<td><img src="./row-before.png" width="360"></td>
<td><img src="./row-after.png" width="360"></td>
</tr>
<tr><th>Before, selected+hover</th><th>After, selected+hover</th></tr>
<tr>
<td><img src="./row-selected-before.png" width="360"></td>
<td><img src="./row-selected-after.png" width="360"></td>
</tr>
</table>

Text position/ellipsis/content are pixel-identical modulo the intentional
normalization (see PR description / commit message for the ledger: padY
4→6px, hover fg(0.06)→accent(0.1), selected accent(0.25)→accent(0.2),
border-bottom fg(0.06)→accent(0.15)).
