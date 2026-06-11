# ash tab: fork-without-exec (forkshell, M6)

**Shows:** the real ash (sh.wasm) terminal tab running every previously-impossible fork-without-exec case from #106 item 1 — subshell with cd isolation (`(cd /; pwd); pwd`), `$(shell-code)` command substitution, subshell variable isolation, a shell function called inside `$()`, a builtin (`while read`) in a pipeline, and a backgrounded subshell (`&`).
**Area:** vendor/busybox/ (ash-forkshell.patch, sh.wasm), js/apps/terminal/ (sh-session.js, sh-worker.js), js/kernel/wasi/futex.js
**Used in:** PR #179 · commit f4e14e69
**Captured:** 2026-06-11

![ash tab running subshells, command substitution, and pipeline builtins via forkshell](./ash-forkshell.png)
