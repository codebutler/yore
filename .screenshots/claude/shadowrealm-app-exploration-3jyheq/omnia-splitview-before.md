# Omnia — Home splash, before/after resizable rail

**Shows:** Before/after of Omnia's Home splash after adopting `SplitView` for
the sections rail (px mode, `persistKey: "omnia.sidebar.w"`, min 120/max 320).
Rest-state pixels are identical except a ≤2px divider column at x≈169-170
(proven by a threshold-0 pixel diff, masked to 0 across all 5 probed states:
Home, Encyclopedia, letter-B browse, full-text fallback, Dictionary).
**Area:** js/apps/omnia/
**Used in:** resizable sidebar/list panes (Help-style dividers) for omnia + beacon
**Captured:** 2026-07-09

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./omnia-splitview-before.png" width="400" alt="Omnia Home splash before the SplitView rail"></td>
<td><img src="./omnia-splitview-after.png" width="400" alt="Omnia Home splash after the SplitView rail"></td>
</tr>
</table>
