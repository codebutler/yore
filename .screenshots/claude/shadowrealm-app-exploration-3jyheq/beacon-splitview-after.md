# Beacon — published post, before/after resizable rail + list

**Shows:** Before/after of Beacon's reading view after adopting two nested
`SplitView`s: rail|rest (`persistKey: "beacon.sidebar.w"`, min 140/max 340)
and list|reader (`persistKey: "beacon.list.w"`, min 180/max 520). Rest-state
pixels are identical except the two ≤2px divider columns at x≈179-180 and
x≈420 (proven by a threshold-0 pixel diff, masked to 0 across all 5 probed
states: empty, composer, composer-preview, published, My Feed — plus a
sidebar-unread-badge probe).
**Area:** js/apps/beacon/
**Used in:** resizable sidebar/list panes (Help-style dividers) for omnia + beacon
**Captured:** 2026-07-09

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./beacon-splitview-before.png" width="400" alt="Beacon reading view before the SplitView dividers"></td>
<td><img src="./beacon-splitview-after.png" width="400" alt="Beacon reading view after the SplitView dividers"></td>
</tr>
</table>
