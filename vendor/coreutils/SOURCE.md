# Vendored coreutils.wasm — provenance

The real [uutils/coreutils](https://github.com/uutils/coreutils) — a Rust
reimplementation of the GNU coreutils — compiled to a single `wasm32-wasip1`
**multicall** binary. The terminal's kernel runs it for the actual
`ls`/`cat`/`cp`/`mv`/`rm`/`mkdir`/`wc`/`head`/`tail`/`sort`/… commands over the
VFS (§14 of `docs/terminal.md`); only the shell intrinsics (`cd`, `export`,
`open`, …) stay in JS. **No JS reimplementation of coreutils.**

Multicall: one `.wasm` provides every applet, dispatched on the first argv
(`coreutils ls …`, `coreutils cat …`). `applets.json` lists the 74 applets the
`feat_wasm` feature builds (the `/bin` mount list).

| | |
|---|---|
| Upstream | `uutils/coreutils` |
| Version | **0.9.0** (pinned) |
| Target | `wasm32-wasip1` |
| Feature | `feat_wasm` (`--no-default-features`) |
| Build opts | `opt-level=z` + `lto` + `strip=symbols` |
| Size | ~7.5 MB |
| License | MIT (see `LICENSE`) |

Layout:
- `coreutils.wasm` — the multicall binary (checked-in static asset; the WASI
  host fetches + compiles it, caching the `WebAssembly.Module` across spawns).
- `applets.json` — applet names enabled by `feat_wasm` (for `/bin` + tab
  completion).
- `build.sh` — reproducible build (self-contained-WASM subvendor; no
  `build.json`, so `vendor/build.sh` skips it — same as doom/wren).
- `wasi-pwd-chdir.patch` — applied by `build.sh` before the cargo build:
  `chdir(getenv("PWD"))` at multicall-`main` start. WASI has no process cwd
  and a host can't set wasi-libc's emulated one (default `"/"`), so without
  this every relative path — including bare `ls`'s implicit `.` — resolved
  against the root regardless of the shell's cwd. The host
  (`js/kernel/wasi/host.js runWasi`) defaults `env.PWD` to its `cwd` argument.
  Same fix as ash's `ash-m3-m4.patch` (docs/terminal.md §23 M4/M4b).
- `LICENSE` — uutils MIT.

**This is a self-contained build** (doom/wren pattern): the committed `.wasm`
runs as-is; the toolchain (rustup + cargo + `rustup target add
wasm32-wasip1`) is only needed to rebuild. Reproduce with
`vendor/coreutils/build.sh`.

## Coverage & gaps (honest, §14.2)

WASI preview1 has no users/groups, real `ioctl`, signals, process spawning, or
(standard) sockets, so:
- **Work well** — the file/text utils we want: `ls cat cp mv rm mkdir touch wc
  head tail sort uniq cut tr seq printf echo true false yes basename dirname
  realpath` + the hashers (`sha256sum`, …).
- **Degraded** — `tty`/`arch`/`nproc`/`uname` (no real machine/tty); `date`
  (no `-s`); column width comes from `$COLUMNS`/`$LINES` (no tty ioctl).
- **Not present** — `grep`/`sed`/`awk` are separate projects (Phase 3:
  ripgrep→wasi, etc.), not part of coreutils.
- **`mv` uses standard WASI rename** — the shared host routes `path_rename`
  to the live VFS move operation, including replacement and directory moves.
  This fixes the earlier ENOTSUP gap without rebuilding or modifying uutils.

The host runs each spawn against the VFS-backed `SyncVfs` (the worker + SAB
futex bridge, `js/kernel/wasi/`), so a `mkdir /System/x` surfaces the VFS's
real EROFS policy as `mkdir: cannot create directory …: Read-only file system`.
