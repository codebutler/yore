# Terminal desktop notifications (OSC 9 / 777 / 99)

**Shows:** A Ghostty terminal raised three desktop notifications via escape sequences, each surfaced as a `notify()` toast (bottom-right, above the taskbar): OSC 9 iTerm2 body-only ("Terminal" / "Build finished — 0 errors"), OSC 777 urxvt title+body ("Backups" / "Snapshot complete"), and kitty OSC 99 with the title and body sent as separate id-keyed commands + base64 body ("Deploy" / "Shipped to prod ✓"). The program's own title becomes the toast header when supplied (OSC 777/99); otherwise "Terminal" labels the source. Works on both renderers via the shared byte-OSC scanner. See §6.1 of docs/terminal.md.
**Area:** js/apps/terminal/ (term-protocol.js parsers + tests, renderer-ghostty.js, renderer-xterm.js, index.js → js/notify.js)
**Used in:** branch claude/terminal-ghostty-renderer-yyz87y
**Captured:** 2026-06-10

![Three terminal-raised desktop notification toasts stacked bottom-right](./terminal-notifications.png)
