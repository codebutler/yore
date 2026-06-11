# sh.wasm M2b — quoted/glob/variable pipeline args

**Shows:** ash (sh.wasm) handling pipelines with quoted args: `seq 1 20 | grep '[0-9][0-9]'` produces only 2-digit numbers (10–20), and `seq 1 4 | sed 's/^/n=/'` produces `n=1`–`n=4`. Both previously failed with "can't create pipe" because the M2b patch rejected any stage whose args contained CTL bytes (quotes, `$`, globs). The fix expands args via ash's own `expandarg(EXP_FULL|EXP_TILDE)` before marshalling to `cb_spawn_pipeline`.
**Area:** vendor/busybox/wasi-compat/ash-cb-spawn.patch
**Used in:** PR #102 · commit TBD
**Captured:** 2026-06-10

![Quoted pipeline args working in ash/sh.wasm](./quoted-pipeline.png)
