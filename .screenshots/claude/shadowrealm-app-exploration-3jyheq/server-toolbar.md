# Server "Visit live site" button — before/after

**Shows:** Server's status-panel action button (also used for the Live
KV/Files/Log panel Refresh/Clear buttons), converted from a hand-rolled
`Button` with per-call size/padding geometry to the shared
`Button.tint()` face (the settings panels' tinted secondary-button recipe,
now reused here). Visibly rounder corners and an accent-tinted fill instead
of the flat outlined rectangle.
**Area:** js/apps/server/
**Used in:** normalization sweep · commit 64c38bd8
**Captured:** 2026-07-09

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./server-toolbar-before.png" alt="Server window before" width="400"></td>
<td><img src="./server-toolbar-after.png" alt="Server window after" width="400"></td>
</tr>
</table>
