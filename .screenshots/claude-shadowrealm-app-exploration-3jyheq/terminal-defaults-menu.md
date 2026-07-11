# Terminal — new-tab defaults menu

**Shows:** Right-clicking the "+" button opens the persisted defaults menu — two
radio groups (Default Renderer: Ghostty / xterm.js; Default Shell: PC Shell /
JS shell (legacy) / Linux), matching the classic behavior. Anchored via the new
`Widget.onRightClick` toolkit seam.
**Area:** js/apps/terminal/index.ts + sdk/gui/toolkit.ts (onRightClick)
**Used in:** PR (Terminal toolkit port) · branch claude-shadowrealm-app-exploration-3jyheq
**Captured:** 2026-07-11

![Terminal defaults menu](./terminal-defaults-menu.png)
