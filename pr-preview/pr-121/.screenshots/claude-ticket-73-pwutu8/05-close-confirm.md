# Terminal — close confirmation with multiple tabs

**Shows:** Closing the window with more than one tab prompts "Close this terminal? 3 tabs will be closed." (sheet on the terminal window). Confirming SIGHUPs every shell, disposes the renderers, and destroys the window — close kills, it does not hide (see issue #90).
**Area:** js/apps/terminal/, js/window-actions.js (close override)
**Used in:** branch `claude/ticket-73-pwutu8` (multi-tab terminal)
**Captured:** 2026-06-09

![Close confirmation dialog](./05-close-confirm.png)
