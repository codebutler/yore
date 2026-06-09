# Terminal sh.wasm M2 — ash running external commands

**Shows:** Before/after of the terminal's new "ash (sh.wasm)" tab. Left: the original JS shell tab. Right: the ash tab with M2 external commands working — `echo`, `for`-loop (builtins), and `ls /Home` (external command routed through cb_spawn → OP.SPAWN → makeWorkerBinRunner).
**Area:** js/apps/terminal/, js/kernel/wasi/, vendor/busybox/
**Used in:** PR #95 · commit 93a56f9
**Captured:** 2026-06-09

<table>
<tr>
<th>Before (JS shell tab)</th>
<th>Menu — ash option</th>
<th>After (ash tab + external ls)</th>
</tr>
<tr>
<td><img src="./m2-before.png" alt="Terminal with JS shell tab open" width="320"/></td>
<td><img src="./m2-menu.png" alt="New tab menu showing ash / sh.wasm option" width="320"/></td>
<td><img src="./m2-after.png" alt="ash tab with echo builtin, for-loop, and ls /Home external command output" width="320"/></td>
</tr>
</table>

### Verified commands:
- `echo "ash (sh.wasm) M2 running"` — builtin, outputs the string
- `for i in a b c; do echo item_$i; done` — builtin for-loop, outputs `item_a`, `item_b`, `item_c`
- `ls /Home` — **external command via cb_spawn** → outputs `Desktop Documents Library Movies Music Shared Site Trash`
