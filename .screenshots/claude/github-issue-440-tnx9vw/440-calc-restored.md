# Verb on a minimized Calc restores + raises it

**Shows:** Calc was minimized, then `tell_app("calc", "evaluate", {expression: "2+3"})` ran — the SAME window (not a second one, not a detached engine) is restored, focused, and shows the result `5`.
**Area:** js/wren/app-dispatch.js (raise-after-verb), js/window-manager/index.js (`frontmostWindow` minimized fallback), js/apps/calc/scripting.ts
**Used in:** PR for issue #440 · branch claude/github-issue-440-tnx9vw
**Captured:** 2026-07-12

![Calc window restored from minimized, showing 5](./440-calc-restored.png)
