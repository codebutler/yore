# Terminal: grep / sed / awk (BusyBox wasm)

**Shows:** A cross-package pipeline in the real Terminal —
`seq 1 6 | awk '{print $1*$1}' | grep -v 16 | sed 's/^/square=/'` →
`square=1 / 4 / 9 / 25 / 36` (coreutils `seq` feeding BusyBox awk → grep → sed,
with the square 16 filtered out). Ticket 91 Phase-3 grep/sed/awk running through
the renderer → JS shell → kernel → BusyBox wasm worker → futex → VFS path.
**Area:** vendor/busybox/, js/kernel/wasi/coreutils.js, js/apps/terminal/session.js
**Used in:** Ticket #91 · branch claude/epic-ptolemy-dz5y08
**Captured:** 2026-06-09

![Terminal running a seq|awk|grep|sed pipeline, output square=1,4,9,25,36](./terminal-grep-sed-awk.png)
