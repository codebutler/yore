# ash tab: job control (M7, #180)

**Shows:** the ash (sh.wasm) tab with full job control — a backgrounded subshell tracked with `$!`, a ticking foreground subshell suspended with `^Z` (output freezes — deferred futex service), `jobs` listing Done/Stopped states, `kill %2` terminating the stopped job (143), and `^C` interrupting a foreground subshell (130).
**Area:** js/apps/terminal/sh-session.js (job table), js/kernel/wasi/futex.js (OP.WRITE_STDOUT), vendor/busybox/ (backgndpid + waitcmd delegation)
**Used in:** PR #188 · commit 92c91f4f
**Captured:** 2026-06-11

![ash tab demonstrating ^Z suspend, jobs, kill, and ^C](./ash-job-control.png)
