# PC Shell — cwd-relative argument Tab completion

**Shows:** Typing `cat Doc` + Tab completes to `cat Documents/`. This is an *argument* (not the first word) and a *relative* path, resolved against ash's live cwd (`/Home`). Both were previously dead ends.
**Area:** js/apps/terminal/ (sh-session.js `complete`, `lastCwd`)
**Used in:** PR (pending) · branch claude/pc-shell-tab-completion-14dknb
**Captured:** 2026-06-28

![PC Shell completing cat Doc to cat Documents/](./term-rel-dir.png)
