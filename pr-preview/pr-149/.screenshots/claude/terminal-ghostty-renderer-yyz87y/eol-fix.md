# Terminal Ghostty renderer — bare-LF staircase fix

**Shows:** Multi-line shell output in the default Ghostty tab. Before: the shell's bare `\n` line breaks staircase (each line starts where the previous ended, cursor floating mid-screen) because ghostty-web's `convertEol` only fires for string input while we feed it raw bytes. After: CR insertion is done on the byte stream, so lines are flush-left and the cursor returns to column 0 — matching the xterm.js renderer exactly.
**Area:** js/apps/terminal/renderer-ghostty.js
**Used in:** branch claude/terminal-ghostty-renderer-yyz87y
**Captured:** 2026-06-10

<table>
<tr><th>Before (staircase)</th><th>After (fixed)</th></tr>
<tr>
<td><img src="./ghostty-output.png" alt="Ghostty output staircasing — error line indented, cursor floating"></td>
<td><img src="./ghostty-eol-fixed.png" alt="Ghostty output flush-left after the EOL fix"></td>
</tr>
</table>

Cross-check against the xterm.js renderer (identical output, confirming the `/Home $ line-one` prompt gluing is shell behavior, not renderer-specific):

![xterm.js renderer, same command](./xterm-compare.png)
