# Terminal sh.wasm — M2 implementation plan (yore_spawn host bridge, #91)

**Goal.** Make the vendored `sh.wasm` (BusyBox `ash`, shipped in PR #95 as the M1
REPL foundation) run **external commands** — `ls`, `grep`, pipelines — by routing
ash's command execution through a `yore_spawn` host import that runs the existing
coreutils/busybox applets in a nested worker and bridges their stdio back. This
is the ticket's "option B" (#91, §10.0).

**Branch.** Continue on `claude/sh-wasm` (the M1 branch, base of PR #95). Commit
incrementally; push to extend PR #95. Do NOT open a new PR.

**Owner context.** Written by the Opus session that built grep/sed/awk (PR #94)
and sh.wasm M1 (PR #95). Read `vendor/busybox/SOURCE.md` first — it documents the
BusyBox→WASI port and the M1/M2 split.

---

## 0. The one thing you cannot fix (don't try)

ash needs `fork()` for everything beyond builtins. There are two cases:

- **fork-then-exec** (external command, pipeline of externals, `$(ls)`): the child
  immediately execs, discarding forked state. **yore_spawn handles this** by
  spawning a fresh applet worker. ← *this is M2.*
- **fork-without-exec** (`$(echo …)` / any `$(builtin)`, `(subshell)` running
  shell code, a shell function in `$()`): runs *shell* code in a child sharing
  parent memory. wasm can't clone an instance. **Leave this broken** — it's the
  documented reason the JS shell stays default. Do not attempt NOMMU re-exec.

A passing M2 = ash runs external single commands + pipelines-of-externals. `$()`
of a *builtin* and subshells staying broken is EXPECTED and acceptable.

---

## 1. Architecture

```
ash worker (sh.wasm)                    main thread                      applet worker
─────────────────────                   ───────────                      ─────────────
evalcommand: CMDUNKNOWN
  yore_spawn(argv)              [C shim, yore_spawn.c]
    marshal argv → yore.spawn import
      [JS] write argbuf→SAB, OP.SPAWN
      store TURN=SERVICER, postMessage 'go' ──▶ servicer.service():
      Atomics.wait(TURN)                          decode argv from SAB
        …blocked (like waitpid)…                  run applet via the kernel runner ──▶ coreutils/busybox.wasm
                                                    ctx.stdout/stderr → terminal output   (its own SAB/servicer
                                                    ctx.stdin → terminal input             for VFS, as today)
                                                  await exit code  ◀──────────────────── exit
        wakes ◀── store exitcode→SAB, TURN=WORKER, notify
    return exitcode
  exitstatus = exitcode
```

Key reuse: the applet still runs through the **existing** `makeWorkerBinRunner`
(`sdk/system/kernel/internal/wasi/coreutils.ts`) — you only build the glue that (a) lets ash ask
for a spawn over the SAB and (b) gives the runner a `ctx` whose stdio is wired to
the terminal.

---

## 2. Build environment (set up first)

The toolchain is NOT in a fresh container. The vendored `build.sh` handles it:

- `vendor/busybox/build.sh` downloads wasi-sdk 25 (set `WASI_SDK=…` to reuse an
  install — this session left one at `/tmp/pcw/wasi-sdk-25.0-x86_64-linux`), clones
  BusyBox 1.36.1 from `github.com/mirror/busybox` (busybox.net's TLS cert is
  expired — use the mirror), and builds **both** `busybox.wasm` (grep/sed/awk) and
  `sh.wasm` (ash). Run it once to confirm a clean baseline:
  `WASI_SDK=/tmp/pcw/wasi-sdk-25.0-x86_64-linux bash vendor/busybox/build.sh`
- A scratch BusyBox tree for reading/experimenting is at `/tmp/pcw/busybox`
  (ash.c line numbers below are from BusyBox 1.36.1 / tag `1_36_1`).
- Node WASI harness for testing sh.wasm headless: `/tmp/pcw/runsh.mjs` runs
  `sh -c '<script>'`. You will EXTEND it to provide the `yore.spawn` import (§7).
- Playwright + chromium are installed in this session; if reclaimed:
  `bun add -D playwright && bunx playwright install chromium`. Dev server:
  `python3 dev-server.py 8099` (sends no-store + COOP/COEP for SharedArrayBuffer).
- `bun test` for JS unit tests; `bunx tsc -p jsconfig.json` must stay clean;
  `bun run format:check` (oxfmt) must pass — run `bunx oxfmt --write --threads=1 js`
  before committing JS.

---

## 3. The ash patch (do this first — it's the riskiest piece)

Patch is **two edits in `shell/ash.c`**, applied to the fresh clone by `build.sh`.
Author it as a unified-diff patch file committed at
`vendor/busybox/wasi-compat/ash-yore-spawn.patch`, applied in `build.sh` (during the
sh.wasm config, after `cp Config.src.orig`, before `make`) with
`patch -p1 < "$COMPAT/ash-yore-spawn.patch"`. Prototype against `/tmp/pcw/busybox`
first, then capture the diff.

**Edit A — stop the premature "not found".** In `evalcommand()` (~line 10513):

```c
    find_command(argv[0], &cmdentry, cmd_flag | DO_ERR, path);
```
→ drop `DO_ERR` so `find_command` doesn't print `name: not found` (it does, at
ash.c:13926 when `act & DO_ERR`) before we get a chance to spawn:
```c
    find_command(argv[0], &cmdentry, cmd_flag, path);
```

**Edit B — route unknown commands to the host.** The `case CMDUNKNOWN:` (~10520)
currently:
```c
    case CMDUNKNOWN:
        status = 127;
        flush_stdout_stderr();
        goto bail;
```
→
```c
    case CMDUNKNOWN:
        flush_stdout_stderr();
        exitstatus = status = yore_spawn(argv);
        goto bail;          /* bail: is at ash.c:10448; keep using it */
```

**Declaration.** Add `extern int yore_spawn(char **argv);` near the top of the patch
(e.g. just before `evalcommand`’s definition, or in the patch's hunk for the
forward-decls block). `yore_spawn` is defined in `yore_spawn.c` (§4), compiled and
linked into sh.wasm by `build.sh`.

Why CMDUNKNOWN and not the `default:` (external) case: coreutils/busybox applets
are not real files in ash's VFS, so `find_command` never resolves them — every
external command lands in CMDUNKNOWN. One hook catches them all, no VFS `/bin`
population and no `find_command` rewrite needed. (A real executable file in the
VFS would hit `default:`→fork→fail; acceptable, that doesn't happen here.)

**Verify (node, before any host work):** temporarily make `yore.spawn` a non-blocking
stub in `runsh.mjs` that reads argv from wasm memory, prints `SPAWN: <argv>`, and
returns 0. Then `sh -c 'ls /work'` must print `SPAWN: ls /work` (NOT `ls: not
found`). This proves the ash side end-to-end before you build the SAB bridge.

---

## 4. `yore_spawn.c` (new, at `vendor/busybox/wasi-compat/yore_spawn.c`)

```c
/* yore_spawn.c — ash's bridge to the host process spawner (#91 option B).
 * ash calls yore_spawn(argv) for any command it doesn't recognize (CMDUNKNOWN).
 * We marshal argv into a NUL-separated buffer and call the blocking `yore.spawn`
 * wasm import; the worker services it over the futex SAB (OP.SPAWN): the main
 * thread runs the applet via the kernel runner, bridges its stdio to the
 * terminal, and returns the exit code. */
#include <string.h>

__attribute__((import_module("cb"), import_name("spawn")))
extern int __yore_spawn(const char *argbuf, int len, int argc);

int yore_spawn(char **argv) {
    static char buf[16384];
    int argc = 0, off = 0;
    for (; argv[argc]; argc++) {
        int n = (int)strlen(argv[argc]) + 1;   /* include NUL */
        if (off + n > (int)sizeof(buf)) return 126;
        memcpy(buf + off, argv[argc], n);
        off += n;
    }
    return __yore_spawn(buf, off, argc);
}
```

`build.sh`: compile it like the other stub objects and add it to the **sh.wasm**
link only (not busybox.wasm):
`clang --target=wasm32-wasi -isystem $COMPAT/include $DEFS -include $COMPAT/wasi_extra.h -O2 -c $COMPAT/yore_spawn.c -o $WORK/yore_spawn.o`
then add `$WORK/yore_spawn.o` to the `build_wasm "$HERE/sh.wasm" …` call's stub args.

**Consequence:** sh.wasm now imports `yore.spawn` in addition to
`wasi_snapshot_preview1`. Update `build.sh`'s import sanity check to ALLOW the
`cb` module for sh.wasm (keep busybox.wasm wasi-only). Update `SOURCE.md`'s
"imports stay wasi-only" line accordingly.

---

## 5. futex.js — add `OP.SPAWN`

`sdk/system/kernel/futex.ts` owns the SAB protocol. Add:

- `OP.SPAWN: 9` to the `OP` enum.
- **Request encoding:** reuse the data region for the NUL-separated argbuf
  (`I_REQ_LEN` = byte length) and `I_ARG_LEN` for argc. (You can pass these via
  the existing `encodeRequest({ path, argLen })` by treating argbuf as `path`
  bytes — but argbuf has embedded NULs, and `encodeRequest` uses `TextEncoder` on
  a string. So add a small `encodeSpawn(v, argbufBytes, argc)` that does
  `v.data.set(argbufBytes, 0); v.ctrl[I_OP]=OP.SPAWN; v.ctrl[I_REQ_LEN]=len;
  v.ctrl[I_ARG_LEN]=argc;` and a `decodeSpawn(v)` returning `{ argv: string[],
  argc }` by slicing `v.data.slice(0, reqLen)` and splitting on `\0`.)
- **Response:** put the exit code in `I_STATUS` (or `I_WROTE`); 0..255.
- **`SyncVfsClient`**: add a `spawn(argbufBytes, argc)` method mirroring the
  existing sync methods — `encodeSpawn`, `store(TURN, SERVICER)`, `onGo()`,
  `Atomics.wait(ctrl, I_TURN, SERVICER)`, then read+return the exit code. (This
  runs in the worker and blocks.)
- **`createServicer`**: in `service()`, branch on `op === OP.SPAWN`. This handler
  is ASYNC and its response is DELAYED until the applet finishes — that's fine,
  the worker is parked in `Atomics.wait`. It needs a `spawn` callback injected
  (like `stdin` is today): `createServicer(sab, asyncVfs, { stdin, spawn })`,
  where `spawn(argv) → Promise<number>` is provided by the sh session (§6). On
  SPAWN: `const code = await spawn(argv); writeSpawnResult(v, code); store(TURN,
  WORKER); Atomics.notify(...)`.

Keep the pure codec (`encodeSpawn`/`decodeSpawn`) separate from the
Atomics/Worker edges so it stays unit-testable under `bun test` (see the existing
`futex.test.js` / `worker.test.js` patterns). **Add a `bun test` for the SPAWN
codec round-trip and for a mock end-to-end spawn.**

---

## 6. The sh session backend (new: `js/apps/terminal/sh-session.js`)

Mirrors `session.js`'s `openSession` but runs **sh.wasm as the shell process**
instead of the JS `createShell`. Shape: `openShSession(opts) → { write, onData,
resize, kill }` (same duplex the renderer wires to).

- Load sh.wasm as a `WebAssembly.Module` (add a `loadSh()` to
  `sdk/system/kernel/internal/wasi/coreutils.ts` next to `loadBusybox()`, pointing at
  `vendor/busybox/sh.wasm`; it's a shell, not an applet package, so it doesn't go
  in the runner's package list).
- Run it in a worker. Either extend `wasi-worker.js` to also accept+provide the
  `cb` import, or add `sh-worker.js`. The worker:
  - builds the WASI imports as today (`runWasi` over the futex `SyncVfsClient` for
    VFS + `BlockingStdin` for interactive stdin via `OP.READ_STDIN`),
  - PLUS provides the `cb` import module: `{ spawn(argbufPtr, len, argc) }`. This
    import reads `len` bytes from the instance's `memory` at `argbufPtr`, copies
    them into the SAB, and calls `client.spawn(bytes, argc)` (the new blocking
    futex method), returning the exit code. (You need the instance's exported
    `memory` inside the import — instantiate, then the import closure reads
    `new Uint8Array(memory.buffer, ptr, len)`.)
  - runs sh.wasm with argv `["sh"]` (interactive) — or `["sh","-i"]`. Env:
    `{ HOME:"/Home", USER:"user", PS1:"$ ", PATH:"/bin", PWD:"/Home" }`, cwd
    `/Home`.
- **The spawn callback** (passed to `createServicer`) is where the magic is: given
  `argv`, run it via the existing kernel runner and bridge stdio:
  - `const ctx = { argv, env, cwd, stdin, stdout, stderr, signal, proc }` where
    `stdout.write`/`stderr.write` push bytes into the SAME `output` pipe the sh
    worker writes to (so applet output reaches the renderer), and `stdin` is the
    terminal input (M2a: an already-ended stream so reads return EOF — defer live
    stdin routing). Get the runner from the kernel (`kernel`'s installed
    wasiRunner is `makeWorkerBinRunner([coreutils, busybox])`). Call it, `await`
    the exit code, return it.
  - Edge: if the runner reports `command not found` (127), that's the correct
    "not found" surface (it already writes `${name}: command not found\n`).

**M2a scope to land first:** single foreground external commands with no stdin
(`ls`, `pwd`, `cat <file>`, `grep pat <file>`, `echo` via /bin). Then iterate.

**M2b (pipelines):** `ls | grep x`. ash's `evalpipe()` (ash.c:9704) forks each
stage and wires `pipe()` fds. With `pipe()` stubbed this fails. Two options —
pick the simpler that works: (i) patch `evalpipe` to run a pipeline as a sequence
of `yore_spawn`s with the host buffering each stage's stdout into the next stage's
stdin; or (ii) implement a real in-wasm `pipe()` (in `wasi_sh_stubs.c`) backed by
an in-memory ring buffer with fake fds, and route the pipeline's external stages
through yore_spawn with those fds mapped. (i) is less code. Pipelines may be left
for a follow-up if time-boxed — land M2a first and commit.

**Live stdin routing (M2c, optional):** for `grep pat` (no file, reads stdin),
terminal input must flow to the running applet, not ash. While a spawn is in
flight, route the session's input bytes to the applet's stdin stream instead of
the sh worker's. Defer unless cheap.

---

## 7. Wire it into the terminal UI

`apps/terminal/index.ts` chooses a session backend per tab. Today every tab is
`openSession` (JS shell). Add a way to launch an ash tab:

- Simplest: in the `newTab` "+" menu (where xterm/ghostty are chosen — see
  `makeRenderer`/the menu), add an entry like **"ash (sh.wasm)"** that opens a tab
  whose session is `openShSession(...)` instead of `openSession(...)`. Keep the
  renderer choice (xterm) orthogonal.
- The session duplex contract is identical, so the renderer wiring in `newTab`
  (`renderer.onData → session.write`, `session.onData → renderer.write`,
  `renderer.onResize → session.resize`) is unchanged.

Follow the app-isolation + UI-primitive rules in `CLAUDE.md` (menus via
`openMenu`, no native chrome).

---

## 8. Verification (MANDATORY — the project rule is "verify in a real browser")

1. **Node, ash side:** `runsh.mjs` with a stub `yore.spawn` → `sh -c 'ls /work'`
   prints `SPAWN: ls /work`.
2. **bun test:** SPAWN codec round-trip + a mock end-to-end (worker spawns a fake
   applet, gets an exit code). `bun test` whole suite stays green;
   `bunx tsc -p jsconfig.json` clean; `bun run format:check` clean.
3. **Browser (the real proof):** `python3 dev-server.py 8099`, then Playwright
   (`chromium.launch({ args:['--no-sandbox'] })`), navigate
   `http://localhost:8099/?user=test&mocknet=1`, open the terminal, launch the
   ash tab, and drive it: type `ls /Home`↵, `echo hi | cat`↵ (if pipelines land),
   `pwd`↵, `for i in 1 2 3; do echo $i; done`↵ (builtin still works), and a real
   external like `cat /Home/<somefile>`↵. Read back the rendered output and
   assert. Capture a screenshot.
4. **Screenshots:** save under `.screenshots/claude/sh-wasm/` with a sidecar `.md`
   per `CLAUDE.md` (template there). Surface via `SendUserFile`.

---

## 9. Commit, push, PR

- Commit incrementally on `claude/sh-wasm` (stage explicitly by path; never
  `git add -A`). Conventional messages (`feat(terminal): …`). Suggested units:
  (1) futex OP.SPAWN + codec + tests, (2) yore_spawn.c + ash patch + build.sh +
  rebuilt sh.wasm, (3) sh-session + worker + spawn servicer, (4) terminal UI
  wiring, (5) browser screenshots.
- Rebuild `sh.wasm` via `build.sh` (don't hand-edit the binary) and commit the new
  binary. Confirm `busybox.wasm` stays byte-identical.
- `git push -u origin claude/sh-wasm` (retry w/ backoff on network errors). This
  extends **PR #95** — do NOT open a new PR.
- Update `vendor/busybox/SOURCE.md`: move the relevant sh.wasm items from "need
  the yore_spawn host bridge (M2)" to "work now", and keep the fork-without-exec
  limitation. Remove this plan file (`docs/terminal-sh-m2-plan.md`) in the final
  commit, or keep it if it reads as useful design doc — your call.

## 10. If you get blocked

If a step is fundamentally stuck (e.g. the nested-worker SAB servicing deadlocks,
or ash's evalpipe patch balloons), **stop and report** precisely what works, what
doesn't, and where — with the failing command/output. Land and commit whatever
*does* work + verify (e.g. M2a single-command even if M2b pipelines don't). Do not
thrash or fake results. A partial, honest, verified M2a is a good outcome.
