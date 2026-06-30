# Calc — pending-operator highlight

**Shows:** After pressing "7 ×", the × operator button is highlighted via the
reactive `.active(computed(() => eng.pending.get() === op))` binding — proof the
signal-driven `bindClass` path works end to end.
**Area:** js/apps/calc/ + sdk/gui/ (toolkit.ts, reactive.ts)
**Used in:** PR #391 · branch claude/shadowrealm-app-exploration-3jyheq
**Captured:** 2026-06-30

![Calc app with the multiply operator highlighted](./calc-toolkit-pending.png)
