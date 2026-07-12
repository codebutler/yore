# tasks ListRow `.group()` — row-hover state, before/after CSS re-back

**Shows:** the tasks app's task row (`ListRow` + `.group()`) hovered anywhere in
the row — the row itself washes with `accent(0.1)` (ListRow's own `.hover()`)
and the due/delete `GhostButton`s brighten to the `.groupHover()` 0.6 opacity
step. Both now real CSS (`&:hover` + `.group:hover &`, routed into
style-rule.ts's `hover`/`groupHover` `@layer`s) instead of a JS pointerenter/
pointerleave listener toggling `_st.group` on every descendant — same visual
result.
**Area:** js/apps/tasks/view.ts, sdk/gui/toolkit.ts (`group()`/`groupHover()`)
**Used in:** PR 1.0b (re-back widget states onto CSS) · commit TBD
**Captured:** 2026-07-12

![tasks row hover before/after](./tasks-group-hover.png)
