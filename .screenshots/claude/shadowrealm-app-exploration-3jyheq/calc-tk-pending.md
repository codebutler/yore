# Calc (toolkit) — pending-operator highlight

**Shows:** After pressing "7 ×", the × operator button is highlighted via the
reactive `.active(computed(() => eng.pending.get() === op))` binding — proof the
signal-driven `bindClass` path works end to end.
**Area:** js/apps/calc-tk/ + sdk/gui/ (toolkit.ts, reactive.ts)
**Used in:** PR (TBD) · branch claude/shadowrealm-app-exploration-3jyheq
**Captured:** 2026-06-30

![Calc toolkit app with the multiply operator highlighted](./calc-tk-pending.png)
