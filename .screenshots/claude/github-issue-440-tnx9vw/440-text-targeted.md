# Explicit window targeting — `window` selector drives the named draft

**Shows:** Two Text drafts open; `tell_app("text", "appendLine", {text: "targeted!"}, window: "Draft")` raised the NAMED window (not the frontmost "Draft 2") and appended there — the targeted draft is now front with the edit visible.
**Area:** js/wren/app-dispatch.js (`opts.window` → resolveNamedWindow + pre-raise), js/apps/butler/tools.js (`tell_app` window param)
**Used in:** PR for issue #440 · branch claude/github-issue-440-tnx9vw
**Captured:** 2026-07-12

![Targeted Text draft raised with the appended line](./440-text-targeted.png)
