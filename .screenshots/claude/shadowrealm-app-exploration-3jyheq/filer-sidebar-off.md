# Filer — places sidebar hidden, before/after toolkit port

**Shows:** Filer with the places sidebar toggled off via the statusbar icon (`StatusToggle` widget, bound to the same `sidebarVisible` signal driving the `SplitView`'s `bindShowA`) — classic vs toolkit port. 0.42% differing pixels (icon/font antialiasing only).
**Area:** js/apps/filer/view.ts (SplitView + StatusToggle)
**Used in:** epic #420 Wave 2 — filer toolkit port
**Captured:** 2026-07-09

| Before (classic) | After (toolkit) |
| --- | --- |
| ![Filer sidebar hidden, classic](./filer-sidebar-off-before.png) | ![Filer sidebar hidden, toolkit port](./filer-sidebar-off-after.png) |
