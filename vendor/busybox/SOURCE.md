# Vendored BusyBox wasm — provenance

Two `wasm32-wasi` **multicall** binaries built from one [BusyBox](https://busybox.net)
1.36.1 tree, the terminal's Phase-3 tools (#91):

- **`busybox.wasm`** — `grep` / `sed` / `awk` (item #1). The text tools — **not**
  part of uutils coreutils (the 74 applets in `vendor/coreutils/`; see §14.2 of
  `vendor/coreutils/SOURCE.md`), so they ship as a second binary mounted on
  `/bin` alongside `coreutils.wasm`.
- **`sh.wasm`** — `ash`, a real shell (item #2). REPL, builtins, `$(())`
  arithmetic, `for`/`while`/`if`/`case`, functions, and parameter expansion all
  work; external commands + pipes need the `cb_spawn` host bridge (see "sh.wasm"
  below). The JS shell supervisor remains the terminal's default.

Multicall, exactly like coreutils: one `.wasm` provides every applet, dispatched
on the first argv (`busybox grep …`, `sh -c …`). `applets.json` is the
`busybox.wasm` `/bin` mount list + the source for `type`/`which`/completion.

| | |
|---|---|
| Upstream | `busybox` (github.com/mirror/busybox) |
| Version | **1.36.1** (pinned, tag `1_36_1`) |
| Target | `wasm32-wasi` (preview1) |
| Toolchain | wasi-sdk 25 (clang 19 + wasi-sysroot) |
| `busybox.wasm` | `awk grep sed`, ~150 KB |
| `sh.wasm` | `ash` + builtins/arith, ~160 KB |
| Build opts | `-Os` + `--gc-sections` + `--strip-all` |
| License | GPL-2.0 (see `LICENSE`) |

Layout:
- `busybox.wasm` / `sh.wasm` — the multicall binaries (checked-in static assets;
  the WASI host fetches + compiles them, caching the `WebAssembly.Module`).
- `applets.json` — `["awk","grep","sed","vi"]` (the `busybox.wasm` `/bin` list).
  `vi` is a full-screen editor (#91 item 3); it works in the terminal's ash tab,
  the default JS-shell tab, and the Ghostty renderer (raw-mode + alt-screen). Its
  only extra shims are `poll()` + `ioctl()` in `wasi-compat/wasi_vi_stubs.c`,
  linked into `busybox.wasm` ONLY (not `sh.wasm`, so ash stays byte-identical).
  `poll()` imports **`cb.poll_stdin`** — the host's "is stdin readable right
  now?" probe (futex `OP.POLL_STDIN`) — for vi's ESC-vs-escape-sequence
  lookahead, so **arrow keys navigate** (#112; the old timeout-threshold shim
  degraded them to their component keys). `ioctl()` answers `TIOCGWINSZ` from
  **`cb.get_winsize`** (futex `OP.GET_WINSIZE`, packed `(cols<<16)|rows`; 0 →
  `ENOTTY` → env fallback), and vi is built with `FEATURE_VI_WIN_RESIZE` on, so
  its `refresh()` re-queries the size after every key — combined with the
  terminal injecting a NUL wake-up key on resize, **resize-mid-edit reflows
  live** (#119; `FEATURE_VI_USE_SIGNALS` stays off — no signals needed).
  busybox.wasm therefore imports `wasi_snapshot_preview1` + `cb.poll_stdin` +
  `cb.get_winsize` (the import check allows exactly those two `cb` imports).
  One vi source patch rides the busybox.wasm build:
  `wasi-compat/vi-win-resize.patch` resets `last_status_cksum` in the
  no-SIGWINCH resize branch so the status line is re-emitted at the new bottom
  row (upstream only forces that from the SIGWINCH handler, which WASI never
  runs); vi.c isn't compiled into sh.wasm, so ash is unaffected.
- `build.sh` — reproducible build of **both** binaries (self-contained-WASM
  subvendor; no `build.json`, so `vendor/build.sh` skips it — like doom/wren).
- `wasi-compat/` — the BusyBox→WASI "patch" that `build.sh` consumes (below).
  `wasi-pwd-chdir.patch` applies to BOTH binaries: `chdir(getenv("PWD"))` at
  multicall-`main` start, so wasi-libc's emulated cwd (default `"/"`, not
  settable by a WASI host) matches the shell's cwd and relative paths in
  grep/sed/awk/vi resolve correctly. In sh.wasm it harmlessly duplicates the
  ash `init()` fix from `ash-m3-m4.patch` (docs/terminal.md §23 M4/M4b).
- `LICENSE` — BusyBox GPL-2.0.

**This is a self-contained build** (doom/wren/coreutils pattern): the committed
`.wasm` files run as-is; the toolchain (wasi-sdk 25 + make + bison) is only
needed to rebuild. Reproduce with
`WASI_SDK=/path/to/wasi-sdk-25.0 vendor/busybox/build.sh`.

## Why BusyBox (and why a port is needed)

`grep`/`sed`/`awk` are separate projects from coreutils; BusyBox provides all
three (plus `ash`) in one small C codebase with a multicall dispatch that
mirrors coreutils — so each binary slots into the existing kernel runner as just
another wasm package (one binary, one `/bin` list).

But WASI preview1 is not Linux — no `fork`/`exec`, signals, `termios`,
users/groups, or real sockets — and BusyBox assumes all of them. The port lives
entirely under `wasi-compat/` (the editable source, like `wren/wren_host.c`;
never hand-edit the upstream tree — re-run `build.sh`):

- **`wasi-compat/include/`** — shim headers for the ~19 POSIX headers wasi-libc
  omits (`pwd.h`, `grp.h`, `termios.h`, `netdb.h`, `sys/wait.h`, `sys/resource.h`,
  `mntent.h`, `utmp.h`, …): just enough types/constants for `libbb` + `ash` to
  COMPILE (`struct passwd`, the termios flag/baud constants, `struct rlimit`, …).
- **`wasi-compat/wasi_extra.h`** — force-included into every translation unit;
  declares the POSIX functions wasi-libc omits (`popen`, `sigaction`, the
  `sigset` ops, `chown`, …), completes `<signal.h>` with `struct sigaction`, and
  defines stray constants (`F_DUPFD`). Guarded by `__ASSEMBLER__`.
- **`wasi-compat/wasi_stubs.c`** — definitions grep/sed/awk reach at runtime:
  `popen`/`pclose` fail (`ENOSYS`; no subprocess), `fchown` no-ops (no
  ownership), `mkstemp` is real (atop `open(O_CREAT|O_EXCL)`, for `sed -i`).
- **`wasi-compat/wasi_sh_stubs.c`** (sh.wasm only) — the POSIX process/identity
  surface `ash` reaches: `get*id`/`getppid`/`umask` (stable non-root identity),
  `dup2`/`pipe` stubs, `sigaction`/`sigprocmask`/`sigfillset` no-ops (the
  terminal delivers `^C` out-of-band), `getrlimit`/`setrlimit`, and the
  `fork`/`execve`/`waitpid` trio. The last three are **M1 stubs** (`ENOSYS`) —
  the `cb_spawn` host bridge (M2) replaces them so ash can run external commands.

Plus the wasm/wasi build knobs:
- **setjmp/longjmp** (awk + ash error recovery) → `-mllvm -wasm-enable-sjlj`,
  which lowers to the wasm **Exception-handling** proposal — every current
  browser implements it, as does the Node WASI used in tests.
- **wasi-libc emulation** for `signal`/`mman`/`process-clocks`/`getpid` via
  `-D_WASI_EMULATED_*` + the matching `-l` libs.
- `busybox.wasm` **patches the shell applet out** (`shell/Config.src`: the
  sh-applet choice defaults to ash → `select`s ash, which we don't want in the
  text-tools binary); `sh.wasm` keeps it.
- BusyBox's `scripts/trylink` is GNU-ld-shaped (`--start-group`,
  `--sort-section`, …) and emits an empty wasm under `wasm-ld`, so `build.sh`
  does the final link by hand from the compiled `.o` files.

## Coverage & gaps (honest)

Each spawn runs in the worker over the VFS-backed `SyncVfs` (`js/kernel/wasi/`),
with blocking stdin and preemptible `^C`.

### busybox.wasm (grep/sed/awk)

The syscall footprint is the same as coreutils' file/text utils (fd read/write,
argv, env — no tty, no processes), so they "just work":

- **Work well** — `grep` (incl. `-E`/`-i`/`-v`/`-c`/`-o`/`-n`/`-r`), `sed`
  (incl. `-E`, `-n`, multiple `-e`, `-i`), `awk` (fields, `NR`/`NF`, `-F`,
  associative arrays, `gsub`/`sub`/`match`, `printf`, math, `BEGIN`/`END`).
- **Not available** — anything that shells out (WASI has no subprocess): awk
  `"cmd" | getline`, `print … | "cmd"`, `system()`, and `sed`'s `s///e`.

### sh.wasm (ash)

`ash` needs `fork()` for everything beyond builtins, and wasm can't clone an
instance. The state of play:

- **Work now (M1)** — the REPL and everything that runs in-process: builtins
  (`echo`, `test`/`[`, `printf`, `read`, `cd`, `export`, `local`, …), `$(())`
  arithmetic, `for`/`while`/`until`/`if`/`case`, functions, aliases, variables +
  parameter expansion (`${x:-y}`, `${#x}`, …), globbing.
- **Work now (M2)** — **single foreground external commands** (`ls`, `grep`,
  `cat`, `sed`, `awk`, …). The `cb_spawn` host bridge (`wasi-compat/cb_spawn.c`)
  intercepts ash's `CMDUNKNOWN` case (the patch in `wasi-compat/ash-cb-spawn.patch`),
  marshals `argv` into the futex SAB via `OP.SPAWN`, and the main-thread servicer
  runs the applet via `makeWorkerBinRunner` (the same applet runner the JS shell
  uses), wiring its stdio to the terminal. sh.wasm now imports `cb.spawn` in
  addition to `wasi_snapshot_preview1`. The ash tab is available in the terminal's
  "+" menu as "New Tab (ash / sh.wasm)".
- **Work now (M2b)** — **pipelines of external commands** with full arg
  expansion. `ash`'s `evalpipe()` detects all-external pipelines (every stage
  is NCMD with no redirections, resolves to CMDUNKNOWN) and dispatches them via
  `cb_spawn_pipeline` → `OP.SPAWN_PIPELINE` → a `spawnPipeline` callback in
  `sh-session.js` that runs stages serially with in-memory pipes. Args are
  expanded via ash's own `expandarg(EXP_FULL|EXP_TILDE)` before marshalling, so
  quoted strings, `$VARIABLES`, globs (`*.js`), and `~` all work:
  `seq 1 20 | grep '[0-9][0-9]'`, `seq 1 4 | sed 's/^/n=/'`,
  `echo "$HOME" | grep Home`, `ls *.txt | wc -l` all work as expected.
  sh.wasm now imports both `cb.spawn` and `cb.spawn_pipeline`. Mixed pipelines
  (some stages are shell builtins) fall back to ash's native `evalpipe`, which
  errors ("can't create pipe") — those remain unsupported.
- **Work now (M3a)** — **file redirections** for external commands and builtins:
  `>` (truncate write), `>>` (append), `<` (stdin read). `dup2` is implemented
  in `wasi-compat/wasi_sh_stubs.c` via WASI `fd_renumber` (patched in
  `vendor/wasi/wasi.mjs` to copy rather than move, and to allow an empty target
  slot). `fcntl(F_DUPFD)` is also implemented so ash's `copyfd()` works. The
  WASI shim's `path_open` allocator was updated to scan for free fd slots rather
  than appending (preventing sparse-array collisions with the dup slot range).
  `2>` (stderr redirect) is handled too. `>&N` fd-dup and here-docs fall back
  to plain spawn.
- **Work now (M3b)** — **`$(external_cmd)` command substitution**. A fast path
  in `evalbackcmd` detects simple NCMD with no redirects or assigns and dispatches
  via `cb_spawn_capture` → `OP.SPAWN_CAPTURE`, which captures the applet's stdout
  directly in the SAB data region and copies it back into wasm linear memory.
  `$(basename /a/b/c)`, `X=$(ls /)`, etc. all work. Builtin `$()` (which needs
  fork) still falls back to the pipe path and fails as before.
- **Work now (M4)** — **`pwd` returns `/Home`** (the actual cwd) instead of `/`.
  ash's init was extended to trust the `PWD` env var if it is absolute (the WASI
  preopened-fd stat check always failed), and to call `chdir(p)` before
  `setpwd(p, 0)` so wasi-libc's internal `__wasilibc_cwd` stays in sync.
- **Work now (M4c, #143)** — **`cd` propagates to spawned externals**. Every
  `cb_spawn*` buffer now begins with a leading NUL-terminated **cwd** field that
  `cb_spawn.c` fills from `getcwd()` (kept current by the `cd` builtin's own
  `chdir()`). The host decodes it and runs the applet with that `cwd`/`env.PWD`,
  so after `cd /Home/Documents` a bare `ls`, a relative `cat foo`, a relative
  redirect `> out.txt`, and pipelines all resolve against the right directory
  instead of the old hardcoded `/Home`. Only `cb_spawn.c` changed, so `sh.wasm`
  was rebuilt; `busybox.wasm` (no `cb_spawn.o`) stays byte-identical.
- **Inherently limited** — **fork-without-exec**: `$(echo …)` and other
  `$(builtin)`, `(subshells)` running shell code, and shell functions in `$()`.
  These run *shell* code in a child sharing parent memory; wasm can't do that
  without re-execing a whole fresh ash with serialized state. This is exactly
  why the JS shell supervisor stays the default (#91, option B, §10.0).

The import sanity check in `build.sh` allows the `cb` module for `sh.wasm`
(busybox.wasm remains wasi-only).

Not to be confused with **#74** (Terminal V2 — a real linux-wasm kernel); this
is just "more tools on the V1 engine" (#91).
