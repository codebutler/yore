# Omnia window, offline/no-corpus state

**Shows:** The Omnia app window with the Omnia disc not installed (sandbox has
no network access to the corpus host), so the result list never renders any
rows — 0 differing pixels between before/after, as expected (this state
never reaches the changed code path). The row-level diff lives in
`row-before-after.md` next to this file (a synthetic harness that exercises
`view.ts:280-297` directly).

**Area:** js/apps/omnia/

**Used in:** PR #430 · epic #420 Wave 2c (ListRow)

**Captured:** 2026-07-09

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./window-before.png" width="360"></td>
<td><img src="./window-after.png" width="360"></td>
</tr>
</table>
