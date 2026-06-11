# Terminal: "+" right-click defaults menu

**Shows:** the terminal's new-tab "+" button right-click menu — two radio groups (Default Renderer: Ghostty/xterm.js, Default Shell: ash/JS shell). Picking a radio updates it in place and keeps the menu open (the screenshot shows xterm.js + JS shell just selected). Left-clicking "+" opens a tab with these defaults immediately, no menu.
**Area:** js/apps/terminal/index.js (defaults + menu), js/menu.js (keepOpen/radioGroup)
**Used in:** PR #195 · commit 292d91b9
**Captured:** 2026-06-11

![terminal new-tab defaults menu](./term-newtab-menu.png)
