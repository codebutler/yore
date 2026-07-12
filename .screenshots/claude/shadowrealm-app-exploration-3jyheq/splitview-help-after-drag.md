# Help's SplitView after a real Playwright pointer drag (px mode)

**Shows:** The Help app's sidebar/content `SplitView` (px mode,
`persistKey: "help.sidebar.w"`) after a mouse-down → several mouse-move steps
→ mouse-up drag on the divider, driven through `Widget.draggable` (compare to
`splitview-before.png`). Pane A widened from 209px to 289px; the width also
round-tripped through a window close + reopen (`localStorage["cb-splitter.help.sidebar.w"] === "289"`),
proving persistence still works after the refactor.
**Area:** `sdk/gui/toolkit.ts` (`SplitView`)
**Used in:** PR 1.1 "Draggable" (shell-migration epic) · branch `wt/draggable`
**Captured:** 2026-07-12

![Help window with its sidebar widened after a real pointer drag on the divider](./splitview-help-after-drag.png)
