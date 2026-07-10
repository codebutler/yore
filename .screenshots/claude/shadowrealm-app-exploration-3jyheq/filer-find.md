# Filer — find bar active, before/after toolkit port

**Shows:** Filer's recursive Find bar open with a query ("e") and live results (search icon, input, clear button, "in PC" scope, match count) — classic hand-rolled bar (js/apps/filer/find.js, retired) vs the new `SearchField` toolkit widget driven by `store.ts`'s `walkFind` (the same walker, moved verbatim).
**Area:** js/apps/filer/ (store.ts's walkFind + dom-host.js's search wiring), sdk/gui/toolkit.ts's new `SearchField` widget
**Used in:** epic #420 Wave 2 — filer toolkit port
**Captured:** 2026-07-09

| Before (classic) | After (toolkit) |
| --- | --- |
| ![Filer find bar, classic](./filer-find-before.png) | ![Filer find bar, toolkit port](./filer-find-after.png) |

Note: the two shots were captured in separate runs, so the listed folders' live "Modified" timestamps differ (real wall-clock, not frozen) — expected non-determinism (per CLAUDE.md's Playwright notes), not a layout defect. Structure/styling (icon, input chrome, scope/count text, close affordance, result rows) matches.
