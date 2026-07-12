# tasks GhostButton `.reveal()` — self-hover state, before/after CSS re-back

**Shows:** the tasks app's delete `GhostButton` (`.reveal()`) at self-hover —
opacity 1 in both revisions. The `.group()`/`.groupHover()`/`.hover()` cascade
moved from JS-recomposed inline `opacity` to a compiled CSS class (real
`:hover` + a `.group:hover &` ancestor rule, both in style-rule.ts's named
`@layer`s) with no visible change.
**Area:** js/apps/tasks/view.ts (ListRow + GhostButton.reveal()), sdk/gui/toolkit.ts
**Used in:** PR 1.0b (re-back widget states onto CSS) · commit TBD
**Captured:** 2026-07-12

![tasks reveal button self-hover before/after](./tasks-reveal-hover.png)
