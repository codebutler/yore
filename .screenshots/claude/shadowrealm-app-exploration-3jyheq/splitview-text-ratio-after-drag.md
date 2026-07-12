# Text's SplitView after a real Playwright pointer drag (ratio mode)

**Shows:** The Text app's editor/preview `SplitView` (ratio mode,
`mode: "ratio"`, a freshly-opened `.md` file so the preview pane defaults
on) after a mouse-down → several mouse-move steps → mouse-up drag on the
divider, driven through `Widget.draggable`. Pane A (the editor) widened
from 379px to 479px — proof the ratio-mode math (fraction of the
SplitView's own width, not a fixed px basis) still works post-refactor.
**Area:** `sdk/gui/toolkit.ts` (`SplitView`)
**Used in:** PR 1.1 "Draggable" (shell-migration epic) · branch `wt/draggable`
**Captured:** 2026-07-12

![Text window with its editor pane widened relative to the preview pane after a real pointer drag](./splitview-text-ratio-after-drag.png)
