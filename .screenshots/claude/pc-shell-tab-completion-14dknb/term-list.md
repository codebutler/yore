# PC Shell — multi-candidate path listing

**Shows:** `ls /Home/` + Tab lists the directory's entries with `ls -F`-style trailing slashes (`Desktop/ Documents/ Games/ Library/ Movies/ Music/ Shared/ Site/ Trash/`), then repaints the prompt with the line intact.
**Area:** js/apps/terminal/ (sh-session.js `complete`) + js/shell/readline.js (`_applyCompletion`)
**Used in:** PR (pending) · branch claude/pc-shell-tab-completion-14dknb
**Captured:** 2026-06-28

![PC Shell listing /Home/ contents on Tab](./term-list.png)
