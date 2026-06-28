# PC Shell — absolute-path Tab completion

**Shows:** Typing `ls /Home/Doc` + Tab completes to `ls /Home/Documents/` — a directory candidate gets a trailing `/` and no word-ending space, so the next Tab descends.
**Area:** js/apps/terminal/ (sh-session.js `complete`) + js/shell/readline.js (`_tab`)
**Used in:** PR (pending) · branch claude/pc-shell-tab-completion-14dknb
**Captured:** 2026-06-28

![PC Shell completing ls /Home/Doc to ls /Home/Documents/](./term-abs-dir.png)
