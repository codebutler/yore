# Server Live KV — history column + deleted-key recovery

**Shows:** Live KV before/after — new per-row history (clock) button with the prior-values menu open on "hits", and the deleted "guestbook" key surfaced dimmed as "(deleted)" for recovery.
**Area:** js/apps/server/index.js + js/net-web/storage.js (kv-versions)
**Used in:** PR #154 · commit b0d25691
**Captured:** 2026-06-11

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td><img src="./server-kv-before.png" alt="Live KV table without history"></td>
<td><img src="./server-kv-after.png" alt="Live KV with history menu and deleted row"></td>
</tr>
</table>
