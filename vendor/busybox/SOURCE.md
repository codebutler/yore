# Vendored busybox.wasm — provenance

[BusyBox](https://busybox.net)'s `grep` / `sed` / `awk` applets, compiled to a
single `wasm32-wasi` **multicall** binary. These are the terminal's Phase-3
text tools — they are **not** part of uutils coreutils (the 74 applets in
`vendor/coreutils/`; see §14.2 of `vendor/coreutils/SOURCE.md`), so they ship as
a second binary mounted on `/bin` alongside `coreutils.wasm`.

Multicall, exactly like coreutils: one `.wasm` provides every applet, dispatched
on the first argv (`busybox grep …`, `busybox awk …`). `applets.json` is the
`/bin` mount list + the source for `type`/`which`/completion.

| | |
|---|---|
| Upstream | `busybox` (github.com/mirror/busybox) |
| Version | **1.36.1** (pinned, tag `1_36_1`) |
| Target | `wasm32-wasi` (preview1) |
| Toolchain | wasi-sdk 25 (clang 19 + wasi-sysroot) |
| Applets | `awk grep sed` (`--allnoconfig` + just these three) |
| Build opts | `-Os` + `--gc-sections` + `--strip-all` |
| Size | ~150 KB |
| License | GPL-2.0 (see `LICENSE`) |

Layout:
- `busybox.wasm` — the multicall binary (checked-in static asset; the WASI host
  fetches + compiles it, caching the `WebAssembly.Module` across spawns).
- `applets.json` — `["awk","grep","sed"]` (the `/bin` mount list).
- `build.sh` — reproducible build (self-contained-WASM subvendor; no
  `build.json`, so `vendor/build.sh` skips it — same as doom/wren/coreutils).
- `wasi-compat/` — the BusyBox→WASI "patch" that `build.sh` consumes (below).
- `LICENSE` — BusyBox GPL-2.0.

**This is a self-contained build** (doom/wren/coreutils pattern): the committed
`.wasm` runs as-is; the toolchain (wasi-sdk 25 + make + bison) is only needed to
rebuild. Reproduce with `WASI_SDK=/path/to/wasi-sdk-25.0 vendor/busybox/build.sh`.

## Why BusyBox (and why a port is needed)

`grep`/`sed`/`awk` are separate projects from coreutils. BusyBox provides all
three POSIX tools in one small C codebase with a multicall dispatch that mirrors
coreutils — so it slots into the existing kernel runner as just a second wasm
package (one binary, one `/bin` list), rather than three bespoke builds.

But WASI preview1 is not Linux — no `fork`/`exec`, signals, `termios`,
users/groups, or real sockets — and BusyBox assumes all of them. The port lives
entirely under `wasi-compat/` (the editable source, like `wren/wren_host.c`;
never hand-edit the upstream tree — re-run `build.sh`):

- **`wasi-compat/include/`** — shim headers for the ~18 POSIX headers wasi-libc
  omits (`pwd.h`, `grp.h`, `termios.h`, `netdb.h`, `sys/wait.h`, `mntent.h`,
  `utmp.h`, …). They supply just enough types/constants for `libbb` to COMPILE
  (e.g. `struct passwd`, the termios flag/baud constants, `struct winsize`).
- **`wasi-compat/wasi_extra.h`** — force-included into every translation unit;
  declares the POSIX functions wasi-libc omits (`popen`, `sigaction`, the
  `sigset` ops, `chown`, …) and completes the `-D_WASI_EMULATED_SIGNAL`
  `<signal.h>` with `struct sigaction`. Guarded by `__ASSEMBLER__` so it's a
  no-op when force-included into `.S` files.
- **`wasi-compat/wasi_stubs.c`** — definitions for the few of those that
  grep/sed/awk actually reach at runtime:
  - `popen`/`pclose` → fail (`ENOSYS`); no subprocesses under WASI, so awk's
    `cmd | getline`, `print | cmd`, and `system()` don't run (see gaps below).
  - `fchown` → no-op success; ownership is meaningless under WASI, and this
    lets `sed -i` preserve-attrs paths succeed instead of aborting.
  - `mkstemp` → real, implemented atop `open(O_CREAT|O_EXCL)` — required for
    `sed -i` temp files.

Plus the wasm/wasi build knobs:
- **setjmp/longjmp** (awk's error recovery) → `-mllvm -wasm-enable-sjlj`. This
  lowers to the wasm **Exception-handling** proposal, so the runtime engine must
  implement it — every current browser (V8/SpiderMonkey/JSC) does, as does the
  Node WASI used in tests. (coreutils, being Rust, never needed this.)
- **wasi-libc emulation** for `signal`/`mman`/`process-clocks`/`getpid` via
  `-D_WASI_EMULATED_*` + the matching `-l` libs.
- The **shell applet is patched out** (`shell/Config.src`: the sh-applet choice
  defaults to ash, which `select`s the ash code that needs real `fork`/`exec`).
  The terminal's JS shell supervisor is the shell; an optional real `sh.wasm`
  remains future work.
- BusyBox's `scripts/trylink` is GNU-ld-shaped (`--start-group`, `--sort-section`,
  …) and emits an empty wasm under `wasm-ld`, so `build.sh` does the final link
  by hand from the compiled `.o` files.

## Coverage & gaps (honest)

Same host as coreutils — each spawn runs in the worker over the VFS-backed
`SyncVfs` (`js/kernel/wasi/`), with blocking stdin and preemptible `^C`. The
syscall footprint of grep/sed/awk is the same as coreutils' file/text utils
(fd read/write, argv, env — no tty, no processes), so they "just work":

- **Work well** — `grep` (incl. `-E`/`-i`/`-v`/`-c`/`-o`/`-n`/`-r`), `sed`
  (incl. `-E`, `-n`, multiple `-e`, `-i`), `awk` (fields, `NR`/`NF`, `-F`,
  associative arrays, `gsub`/`sub`/`match`, `printf`, math, `BEGIN`/`END`).
- **Not available** — anything that shells out, because WASI has no subprocess:
  awk `"cmd" | getline`, `print … | "cmd"`, and `system()` return an error.
  `sed`'s `s///e` (execute) is likewise unavailable.
- **No-op** — file ownership (`fchown`): WASI has no uids, so `sed -i` keeps the
  file but can't transfer ownership (there is none).

Not to be confused with **#74** (Terminal V2 — a real linux-wasm kernel); this
is just "more tools on the V1 engine" (#91).
