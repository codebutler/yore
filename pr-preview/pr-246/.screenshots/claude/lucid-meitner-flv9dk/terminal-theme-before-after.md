# Terminal: token-derived theme + OSC 133 gutter (before/after)

**Shows:** Terminal window before (hardcoded dark theme, no gutter) and after (theme derived from css/tokens.css, OSC 133 prompt-mark gutter with an amber dot on the failed `cat`), in dark and light OS schemes. Before, light and dark looked identical; after, the terminal follows the OS flip.
**Area:** js/apps/terminal/ (renderer-ghostty.js, renderer-xterm.js, term-theme.js, term-marks.js), js/shell/index.js
**Used in:** issue #124 · commit 58ef176c
**Captured:** 2026-06-11

<table>
<tr><th></th><th>Before</th><th>After</th></tr>
<tr><td>Dark</td><td><img src="./terminal-before-dark.png" width="380"></td><td><img src="./terminal-after-dark.png" width="380"></td></tr>
<tr><td>Light</td><td><img src="./terminal-before-light.png" width="380"></td><td><img src="./terminal-after-light.png" width="380"></td></tr>
</table>
