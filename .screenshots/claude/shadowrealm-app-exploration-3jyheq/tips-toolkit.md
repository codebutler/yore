# Tips (Tip of the Day) on the sdk/gui toolkit

**Shows:** The ported Tip of the Day window — full-height banner band with the lightbulb, "Did You Know…" heading, rotating tip, labeled Checkbox, and plain toolkit Buttons on the new defaults (base.css face + the dialog-chrome minW 72 — the classic app's tips-only 84px min-width is dropped, the one deliberate divergence). Everything else 0 differing pixels vs the classic app in the rest, tip-3, and boot-auto-open states (verified with a harness that hides overlapping boot windows and keeps `.fade-in` — see gui-apps.md "Screenshot-harness traps").
**Area:** js/apps/tips/ · sdk/gui/toolkit.ts
**Used in:** PR #415 · commit aad7ebed
**Captured:** 2026-07-08

![Tips toolkit port](./tips-toolkit.png)
