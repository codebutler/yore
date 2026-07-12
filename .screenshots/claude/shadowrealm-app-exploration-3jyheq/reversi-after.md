# Reversi after driver retype (no behavior change)

**Shows:** A Reversi window after `reversi-window.ts` was retyped to real DOM types: a legal opening move was clicked headlessly and the board applied it (6 visible discs, flips rendered) — the driver's grid build, click handling, and render loop are unchanged.
**Area:** js/apps/reversi/reversi-window.ts (type-ratchet PR 0, dom-typed driver unit)
**Used in:** shell-migration epic PR 0 · this branch
**Captured:** 2026-07-12

![Reversi board after an applied opening move](./reversi-after.png)
