# sh.wasm M2b — Pipeline Support

**Shows:** Terminal running multi-stage pipelines of external commands: `ls -1 /` outputs 4 lines; `ls -1 / | grep Network` filters to just `Network`; `ls -1 / | grep xyz` produces no output (correct empty match); `ls -1 / | wc -l` produces `4` (correct line count piped through).
**Area:** js/apps/terminal/, js/kernel/wasi/futex.js, vendor/busybox/
**Used in:** PR (TBD) · commit (TBD)
**Captured:** 2026-06-09

![sh.wasm pipeline M2b working](./sh-pipeline-m2b.png)
