# Text verb with ONLY minimized windows succeeds and shows the edit

**Shows:** Every Text window was minimized; `tell_app("text", "appendLine", {text: "woken up"})` no longer throws `APP_NOT_RUNNING` — the frontmost draft is restored + raised with the appended line visible.
**Area:** js/apps/text/index.ts (`frontEntry`), js/wren/app-dispatch.js (raise-after-verb)
**Used in:** PR for issue #440 · branch claude/github-issue-440-tnx9vw
**Captured:** 2026-07-12

![Text window restored from minimized showing the appended line](./440-text-woken.png)
