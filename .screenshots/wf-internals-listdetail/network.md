# Internals — Network tab (Messages sub-tab), before/after ListDetail

**Shows:** the Network tab's message-log/payload master-detail pane, before
(the `.cb-detail-split` CSS grid) and after (resizable `ListDetail`,
`mode: "px"`, `fixedPane: "b"`, `min: 220`, `max: 320`, `defaultPx: 320`).
**Area:** js/apps/internals/view-network.ts
**Used in:** PR TBD (branch `wf-internals-listdetail`)
**Captured:** 2026-07-09

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./network-before.png" alt="Network Messages tab before — log + payload pane, 8px CSS gap"></td>
<td><img src="./network-after.png" alt="Network Messages tab after — same layout, thin draggable divider replaces the gap"></td>
</tr>
</table>
