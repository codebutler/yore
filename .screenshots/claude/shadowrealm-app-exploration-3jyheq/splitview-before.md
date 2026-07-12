# SplitView dividers before drag (help / filer / text)

**Shows:** Three windows (Help, Filer, a markdown Text document) laid out
side by side, each showing its `SplitView` divider at rest before any
pointer drag — Help and Filer are px-mode sidebar splits, Text is the
ratio-mode editor/preview split.
**Area:** `sdk/gui/toolkit.ts` (`SplitView`, refactored onto the new
`Widget.draggable` primitive)
**Used in:** PR 1.1 "Draggable" (shell-migration epic) · branch `wt/draggable`
**Captured:** 2026-07-12

![Three cb-windows (Help, Filer, drag-test.md in Text) with their SplitView dividers at rest](./splitview-before.png)
