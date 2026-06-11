# Terminal tab title — shell-set OSC title

**Shows:** The terminal tab labelled with the shell's title (the cwd, here `/Network`, with $HOME shown as `~`) instead of a bare tab number. The shell emits an OSC 0 title the way bash's PS1 does — cwd at the prompt, the running command's name while one runs — and both renderers surface it as the tab label. Sessions that emit no title (ash, custom Linux) keep the number.
**Area:** js/shell/index.js, js/apps/terminal/
**Used in:** branch claude/terminal-ghostty-renderer-yyz87y
**Captured:** 2026-06-10

![Terminal tab labelled /Network from the shell's OSC title](./tab-title.png)
