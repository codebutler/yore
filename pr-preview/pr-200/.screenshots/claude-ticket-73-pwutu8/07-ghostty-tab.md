# Terminal — Ghostty renderer tab

**Shows:** A tab running the Ghostty renderer (ghostty-web: Ghostty's Zig VT100 parser → WASM + a Canvas renderer). `echo … && ls /Home` typed and rendered through Ghostty, confirming input (hidden textarea) + output (Canvas) work end-to-end over the same wasm-coreutils session.
**Area:** js/apps/terminal/renderer-ghostty.js, vendor/ghostty/
**Used in:** branch `claude/ticket-73-pwutu8` (Ghostty renderer option)
**Captured:** 2026-06-09

![Ghostty renderer tab](./07-ghostty-tab.png)
