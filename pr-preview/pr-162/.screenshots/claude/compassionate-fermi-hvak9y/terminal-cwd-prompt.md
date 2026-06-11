# Terminal: cwd-aware relative paths + prompt-after-output

**Shows:** the same Terminal session (`ls` → `cd Documents` → `ls` → `echo … > note.txt` → `cat note.txt` → `cd /` → `ls`) before and after the fix. Before: every `ls` lists `/` regardless of cwd, relative paths (`cat note.txt`) ENOENT, and command output lands AFTER the next prompt on the same line. After: relative paths resolve against the shell's cwd and output precedes the prompt.
**Area:** js/shell/readline.js · js/kernel/wasi/host.js · vendor/coreutils · vendor/busybox
**Used in:** branch claude/compassionate-fermi-hvak9y · commit b2572d8+
**Captured:** 2026-06-11

<table>
<tr><th>before</th><th>after</th></tr>
<tr>
<td><img src="./terminal-cwd-prompt.before.png" alt="before: ls lists root from /Home, output after prompt" width="420"></td>
<td><img src="./terminal-cwd-prompt.after.png" alt="after: ls lists cwd, output before prompt" width="420"></td>
</tr>
</table>
