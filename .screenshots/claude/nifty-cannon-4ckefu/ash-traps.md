# ash tab: live signal/trap delivery (#180 part 3)

**Shows:** ^C breaking a busy loop running inside ash itself (status 130 — previously unkillable), a `trap … INT` handler firing on ^C at the prompt, and `kill -INT %1` running a background subshell's own trap handler while the job keeps running (then terminated, Done(143)).
**Area:** js/kernel/wasi/futex.js (I_SIGNAL cell, raiseSignal), js/apps/terminal/sh-session.js (kill -SIG, root ^C), vendor/busybox/ (evaltree/cmdloop poll_signal hooks)
**Used in:** PR #TBD · commit TBD
**Captured:** 2026-06-11

![ash tab demonstrating ^C trap delivery and kill -INT](./ash-traps.png)
