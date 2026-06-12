# ash `cd` propagates to spawned externals (#143)

**Shows:** The terminal's ash (sh.wasm) tab after the fix — `cd /Home/Documents`
then a bare `ls` lists the Documents directory (not the old hardcoded `/Home`),
and `cat notes.txt` resolves a relative path against the new cwd.
**Area:** js/apps/terminal/ (sh-session.js), js/kernel/wasi/futex.js, vendor/busybox/wasi-compat/cb_spawn.c (sh.wasm rebuild)
**Used in:** issue #143 · branch claude/issue-143-8gar8g
**Captured:** 2026-06-11

![ash cd propagates to ls/cat in /Home/Documents](./ash-cd-propagates.png)
