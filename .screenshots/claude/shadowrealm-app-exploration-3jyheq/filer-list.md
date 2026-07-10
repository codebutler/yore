# Filer — list view, before/after toolkit port

**Shows:** Filer at `/` in list view (Name/Kind/Size/Modified columns via the shared folder-view.js's `<cb-table>`, unchanged) — classic vs the toolkit port. 0.87% differing pixels, same places-sidebar highlight nuance as the icon-view shot.
**Area:** js/apps/filer/ (view.ts / dom-host.js / store.ts)
**Used in:** epic #420 Wave 2 — filer toolkit port
**Captured:** 2026-07-09

| Before (classic) | After (toolkit) |
| --- | --- |
| ![Filer list view, classic](./filer-list-before.png) | ![Filer list view, toolkit port](./filer-list-after.png) |

Note: `css/cb-table.css` is deliberately NOT adopted by either the classic or ported window (a pre-existing omission in the classic app, preserved here for pixel parity rather than silently fixed as a drive-by — see the comment in `js/apps/filer/dom-host.js`).
