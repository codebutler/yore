# sh.wasm M2b — ash pipelines + cooked-mode echo

**Shows:** The real **ash** tab (BusyBox banner, `$ ` prompt — opened via the
terminal's "+" menu, *not* the JS shell), running pipelines of external commands.
Keystrokes are now echoed by the new cooked-mode line discipline (`js/tty/`),
wired into the ash session — so typed commands are visible (ash itself doesn't
echo):
- `echo hello from ash` → `hello from ash` (builtin)
- `ls -1 /Home | grep Doc` → `Documents` (2-stage pipeline via `cb_spawn_pipeline`)
- `seq 1 6 | grep -v 4 | wc -l` → `5` (3-stage; coreutils `seq` → busybox `grep` → coreutils `wc`)

**Area:** js/apps/terminal/sh-session.js (line discipline), js/kernel/wasi/futex.js (`OP.SPAWN_PIPELINE`), vendor/busybox/
**Used in:** branch `claude/sh-wasm-m2b`
**Captured:** 2026-06-09

![ash tab running pipelines with echoed commands](./sh-pipeline-m2b.png)
