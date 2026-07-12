# Filer's SplitView after a real Playwright pointer drag (px mode)

**Shows:** The Filer app's tree/body `SplitView` (px mode,
`persistKey: "filer.sidebar.w"`) after a mouse-down → several mouse-move
steps → mouse-up drag on the divider (dragged toward the left edge), driven
through `Widget.draggable`. Pane A (the tree) narrowed from 168px to 108px.
**Area:** `sdk/gui/toolkit.ts` (`SplitView`)
**Used in:** PR 1.1 "Draggable" (shell-migration epic) · branch `wt/draggable`
**Captured:** 2026-07-12

![Filer window with its tree pane narrowed after a real pointer drag on the divider](./splitview-filer-after-drag.png)
