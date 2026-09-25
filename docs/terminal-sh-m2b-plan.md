# Terminal sh.wasm — M2b plan: pipelines (`ls | grep x`)

**Goal.** Make ash run **pipelines of external commands** — `ls | grep foo`,
`cat f | grep x | wc -l` — by routing them through the host (real kernel pipes
between stages), building on the M2a `yore_spawn` bridge. PRs #94 (grep/sed/awk) and
#95 (sh.wasm M1+M2a + the worker-COEP fix) are already **merged to `main`** — this
M2a infra is now in `main`. Work on branch `claude/sh-wasm-m2b` (already checked
out, off `main`); commit incrementally and push. **Do NOT open a PR** — the
reviewing session handles PRs with the user.

**Read first:** `docs/terminal-sh-m2-plan.md` (M2a infra: yore_spawn, futex
`OP.SPAWN`, the ash `CMDUNKNOWN` patch, sh-session/sh-worker), `vendor/busybox/SOURCE.md`,
`CLAUDE.md`. The M2a code you're extending: `js/apps/terminal/sh-session.js`,
`js/apps/terminal/sh-worker.js`, `sdk/system/kernel/futex.ts` (`OP.SPAWN`),
`sdk/system/kernel/internal/wasi/coreutils.ts` (`makeWorkerBinRunner`), `vendor/busybox/wasi-compat/`
(`ash-yore-spawn.patch`, `yore_spawn.c`).

## Scope (land in this order, commit each)
1. **M2b-1 — all-external pipelines** (every stage resolves to `CMDUNKNOWN`, i.e.
   coreutils/busybox applets): `ls | grep x`, `cat f | grep x | wc -l`. This is the
   deliverable. True streaming via kernel pipes.
2. **M2b-2 (stretch, optional)** — a leading **builtin** stage (`echo X | grep x`,
   `printf … | sed …`): run the builtin in ash capturing its stdout into a buffer,
   then feed that as the pipeline's stdin. Only if cheap; otherwise defer.

**Do NOT** attempt arbitrary builtin/external interleaving or `$(…)` — fork-without-exec
is impossible on wasm (documented). A verified M2b-1 is a good outcome.

## The ash side (prototype FIRST, like M2a)
`evalpipe()` in `shell/ash.c` (~line 9690) loops `n->npipe.cmdlist`, calling
`pipe()` + `forkshell()` per stage — both fail on wasm (pipe stub = ENOSYS, fork
= ENOSYS). Patch it:

- Walk `n->npipe.cmdlist`. If **every** stage is a simple command (`NCMD`) that
  `find_command` resolves to `CMDUNKNOWN` (an external applet — reuse the same
  resolution the M2a `CMDUNKNOWN` patch hooks), collect each stage's argv into a
  serialized form and call a new **`yore_spawn_pipeline(stages)`** import; set
  `exitstatus` to the last stage's status; skip the fork loop.
- Otherwise fall back to the existing path (which errors today — fine; that's the
  mixed/builtin case, deferred to M2b-2).
- Add the patch to `vendor/busybox/wasi-compat/ash-yore-spawn.patch` (extend it) so
  `build.sh` applies it. Prototype against `/tmp/pcw/busybox` first; rebuild sh.wasm
  via `WASI_SDK=/tmp/pcw/wasi-sdk-25.0-x86_64-linux bash vendor/busybox/build.sh`.

`yore_spawn_pipeline` C shim (in a new `vendor/busybox/wasi-compat/` file or extend
`yore_spawn.c`): marshal N argv arrays into one buffer (e.g. lengths + NUL-joined),
call a blocking `yore.spawn_pipeline` import, return the final exit code. Mirror
`yore_spawn.c`'s marshalling.

## The host side
- **`futex.js`**: add `OP.SPAWN_PIPELINE` (next int after `OP.SPAWN`), with
  encode/decode for an array of argv arrays + a result (exit code). Add a
  `SyncVfsClient.spawnPipeline(...)` blocking method and a servicer branch that
  awaits an injected `spawnPipeline(stages) → Promise<number>` callback (same shape
  as the M2a `spawn` injection). Unit-test the codec + a mock end-to-end (extend
  the existing `futex.test.js` / `spawn.worker.fixture.js` patterns).
- **`sh-worker.js`**: add `yore.spawn_pipeline` to the `cb` import module (reads the
  marshalled stages from wasm memory, calls `client.spawnPipeline`).
- **`sh-session.js`**: implement the `spawnPipeline(stages)` callback — run each
  stage via the existing `makeWorkerBinRunner` runner, wiring `kernel.pipe()` (see
  `sdk/system/kernel/internal/`) between stages: stage[i].stdout → stage[i+1].stdin; first stage
  stdin = EOF (M2b-1); last stage stdout/stderr → the terminal (`emitData`).
  Return the **last** stage's exit code. Reuse the M2a spawn-servicer wiring.

## Verify (MANDATORY)
1. **node** (stub `yore.spawn_pipeline` in `/tmp/pcw/runsh.mjs`): ash routes
   `ls | grep x` to the pipeline import with both stages' argv.
2. **`bun test`** whole suite green + new pipeline codec/e2e tests.
3. **Browser, BOTH conditions:**
   - dev-server (`python3 dev-server.py 8099`, `?user=test&mocknet=1`): launch the
     ash tab, run `ls /Home | grep Doc`, `seq 1 5 | grep -v 3`, `cat /Home/Site/index.html | wc -l`.
   - **Pages repro** (the COEP path — a server with NO COOP/COEP + coi-serviceworker;
     ask the reviewer/notes for the local `pages-server.py` at `/tmp/pcw/`, or serve
     the repo headerless): confirm pipelines work there too (the `make-worker.js`
     Blob-shim already makes workers load on Pages — don't regress it).
   - Screenshot the working pipeline → `.screenshots/claude/sh-wasm/` + sidecar `.md`.

## Gates BEFORE every push (all four — the M2a hand-off missed lint/format → CI red)
`bunx tsc -p jsconfig.json` · `bun run lint` (oxlint) · `bun run format:check`
(run `bunx oxfmt --write --threads=1 js` to fix) · `bun test`. Rebuild `sh.wasm`
via `build.sh` (never hand-edit the binary); confirm `busybox.wasm` stays
byte-identical. Commit per unit, push to `claude/sh-wasm-m2b`, end messages with
the session URL. **Do NOT open a PR.** Update `vendor/busybox/SOURCE.md` (move
pipelines from "Not yet" to "work now").

## If blocked
If the `evalpipe` patch balloons or the nested-pipe servicing deadlocks, STOP,
commit what works + is verified, and report precisely what works / what doesn't /
where (with failing output). Don't thrash or fake results.
