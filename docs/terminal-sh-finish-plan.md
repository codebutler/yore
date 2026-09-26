# Terminal sh.wasm — "finish the shell" plan (complete #102 before vi)

Land the remaining external-command shell features into PR #102 (branch
`claude/sh-wasm-m2b`, off `main`; M2a/M2b yore_spawn + yore_spawn_pipeline + the
cooked-mode echo are already there). Do them **in this priority order, committing
+ verifying each before the next**. If a later one balloons, land the earlier
ones + report — don't block the whole batch on the hardest.

Read first: `vendor/busybox/SOURCE.md` ("Not yet" list names these), the M2a/M2b
code (`js/apps/terminal/sh-session.js`, `js/apps/terminal/sh-worker.js`,
`sdk/system/kernel/futex.ts`, `vendor/busybox/wasi-compat/ash-yore-spawn.patch`,
`yore_spawn.c`), `CLAUDE.md`. Build/test env is the same as M2b (wasi-sdk at
`/tmp/pcw/wasi-sdk-25.0-x86_64-linux`, `vendor/busybox/build.sh`, scratch ash at
`/tmp/pcw/busybox`, `/tmp/pcw/runsh.mjs`, dev-server `python3 dev-server.py 8099`
+ Pages repro `python3 /tmp/pcw/pages-server.py 8200` — verify **both**).

## 1. M2c — live stdin to the foreground applet (JS only, do first)
Today the spawn callbacks give the applet **EOF stdin** (`{ read: () => null }`),
so `grep pat` / `cat` / `sort` (no file) read nothing. Route terminal input to
the running applet instead. This is all in `sh-session.js` — **no ash patch**:
- Add a "foreground stdin sink": default = ash (`pushStdin`); while a spawn is
  in flight, = the applet's stdin queue. The `LineDiscipline.onLine` already
  delivers cooked lines — route them to the current sink. `^D` → EOF the applet.
- `spawnApplet(argv)`: give the applet a `stdin` that pulls from a live queue the
  LD feeds for the spawn's duration; restore ash as the sink on finish.
- `spawnPipeline(stages)`: the **first** stage's stdin = the terminal (live
  queue); later stages keep reading the previous stage's buffered output.
- Verify (both conditions): `grep -n Doc` (type lines, then `^D`) filters typed
  input; `cat` echoes typed lines back; `grep foo | wc -l` over typed input.

## 2. Redirections — `>`, `>>`, `<`, `2>` (ash patch + host, hardest — do second)
`echo hi > f`, `cmd 2> err`, `cmd < in`. ash opens the redirect target but the
`dup2` is stubbed, so the applet still writes to the terminal (and `> /dev/null`
errors). For the **yore_spawn (single external)** path: in the `CMDUNKNOWN` patch,
before calling `yore_spawn`, walk `cmd->ncmd.redirect`, expand each target, and
pass `{fd, op, path}` records to a new `yore_spawn` variant (extend the SAB
`OP.SPAWN` payload). The host opens the VFS file and wires the applet's
stdout/stderr to it (write) or its stdin from it (read `<`), instead of the
terminal. Append (`>>`) = open-for-append. Keep ash from also half-applying the
redirect if it conflicts (test `> f` doesn't leave an empty ash-opened file).
Defer redirections **inside pipelines** (the M2b patch already falls back on
stages with redirects) — single-command redirects are the goal. Verify: `seq 1 3
> /Home/out.txt` then `cat /Home/out.txt` → 1 2 3; `cat < /Home/out.txt`;
`ls /nope 2> /Home/err.txt` then `cat /Home/err.txt`.

## 3. `$(external_cmd)` substitution (ash patch — do third)
`x=$(ls)`, `echo "today: $(date)"`. ash's `evalbackcmd` forks + pipes to capture
a child's stdout; for a **simple external** command, route it through yore_spawn
capturing stdout into a buffer, and hand that back as the substitution result
(strip the trailing newline like ash does). `$(builtin)` / `$(shell code)` stays
unsupported (fork-without-exec — leave it). Verify: `echo "[$(seq 1 3 | tr '\n'
' ')]"` (subst of an external pipeline) and `x=$(basename /a/b/c); echo $x`.

## 4. `pwd` → `/` instead of `/Home` (minor — do last)
ash's `pwd` builtin uses `getcwd()`, which wasi-libc returns as `/` (its default)
rather than the worker's `/Home` cwd. Either set the wasi cwd so `getcwd`
returns `/Home`, or make ash's pwd honor `PWD` (already set in the env). Smallest
fix that makes `pwd` print `/Home` and stays consistent after `cd`. Verify `pwd`
→ `/Home`, `cd /Home/Documents; pwd` → `/Home/Documents`.

## Gates (ALL FOUR, before every push — CI enforces)
`bunx tsc -p jsconfig.json` · `bun run lint` · `bun run format:check` (fix with
`bunx oxfmt --write --threads=1 js`) · `bun test`. Rebuild `sh.wasm` via build.sh
for any C/patch change; **`busybox.wasm` MUST stay byte-identical**. Update
`vendor/busybox/SOURCE.md` as each item lands (move from "Not yet" to "Work
now"). Add a screenshot per feature to `.screenshots/claude/sh-wasm-m2b/` + sidecar.

## Commit / scope / honesty
Commit incrementally on `claude/sh-wasm-m2b`, stage by path, conventional
messages ending with `https://claude.ai/code/session_018X8h15tfPez5bRNufSffMU`.
Push to `claude/sh-wasm-m2b` (retry on network errors). **Extend PR #102 — no new
PR, no merge, no other branches.** Verify every claim in a real browser (both the
dev-server and the Pages/SW condition). If an item proves intractable, STOP on
that item, keep the safe fallback, commit what works + is verified, and report
precisely what works / what doesn't / where. Don't thrash or fabricate.

Final message: concise per-item status (done / partial / deferred) with verifying
evidence + screenshots, branch state, and `busybox.wasm` byte-identical?
