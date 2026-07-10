# Filer — icon view, before/after toolkit port

**Shows:** Filer at `/` in icon-grid view (places sidebar, toolbar, status bar) — classic template.html/style.css app vs the sdk/gui toolkit port. 0.87% differing pixels, all inside the places-sidebar tree (root "PC" row selection highlight — the port's `Tree` widget marks the initial path selected on mount; the classic tree-sidebar.js also sets `value="/"` on its first render but the highlight isn't visible in the baseline shot, an async-timing quirk) and the active icon-view-toggle segment's antialiasing.
**Area:** js/apps/filer/ (view.ts / dom-host.js / store.ts), sdk/gui/toolkit.ts (DataTable, SearchField)
**Used in:** epic #420 Wave 2 — filer toolkit port
**Captured:** 2026-07-09

| Before (classic) | After (toolkit) |
| --- | --- |
| ![Filer icon view, classic](./filer-icons-before.png) | ![Filer icon view, toolkit port](./filer-icons-after.png) |
