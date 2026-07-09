# Internals — Bus tab (Events sub-tab), before/after ListDetail

**Shows:** the Bus tab's event-log/payload master-detail pane, before (the
`.cb-detail-split` CSS grid, `minmax(220px, 320px)` fixed-clamp detail
column) and after (resizable `ListDetail`, `mode: "px"`, `fixedPane: "b"`,
`min: 220`, `max: 320`, `defaultPx: 320`).
**Area:** js/apps/internals/view-bus.ts
**Used in:** PR TBD (branch `wf-internals-listdetail`)
**Captured:** 2026-07-09

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./bus-before.png" alt="Bus tab before — log + payload pane, 8px CSS gap"></td>
<td><img src="./bus-after.png" alt="Bus tab after — same layout, thin draggable divider replaces the gap"></td>
</tr>
</table>
