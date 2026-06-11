# Terminal escape-sequence features

**Shows:** Two Terminal tabs both opened in `/Network` — the second was launched with "New Tab" and inherited the first tab's cwd via the shell's OSC 7 report (new-tab-here). The tab titles track the cwd (OSC 0). This branch also adds, across both renderers: the bell (BEL → system beep + a one-shot pane flash), mouse reporting (DECSET 1000/1002/1003 + SGR 1006), focus reporting (1004), OSC 52 program→clipboard, and OSC 8 hyperlink clicks routed to the desktop (xterm). See the coverage table in §6.1 of docs/terminal.md.
**Area:** js/apps/terminal/ (renderer-ghostty.js, renderer-xterm.js, term-protocol.js), js/shell/index.js
**Used in:** branch claude/terminal-ghostty-renderer-yyz87y
**Captured:** 2026-06-10

![Two terminal tabs both in /Network, demonstrating OSC 7 new-tab-here](./escape-features.png)
