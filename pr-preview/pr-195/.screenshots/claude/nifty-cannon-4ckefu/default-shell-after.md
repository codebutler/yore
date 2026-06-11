# Terminal: ash is the default shell (§10.0 reversed)

**Shows:** before/after of the terminal's default tab. Before: the JS shell (`/Home $` prompt). After: BusyBox ash (sh.wasm) under the Ghostty renderer with the JS shell's readline — banner, forkshell subshell, ↑-history recall, Tab completion (`ec<Tab>` → `echo`), multi-line PS2 continuation, and a `trap INT` firing on ^C at the prompt.
**Area:** js/apps/terminal/ (index.js kind mapping, sh-session.js readline integration), js/shell/readline.js (reused), renderer-ghostty.js (len-0 write guard)
**Used in:** PR #195 · commit a2e27b66
**Captured:** 2026-06-11

<table><tr>
<th>Before (JS shell default)</th><th>After (ash default + readline)</th>
</tr><tr>
<td><img src="./default-shell-before.png" alt="JS shell default tab"></td>
<td><img src="./default-shell-after.png" alt="ash default tab with readline"></td>
</tr></table>
