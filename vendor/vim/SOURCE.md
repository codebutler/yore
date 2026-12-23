# Vendored Vim wasm — provenance

A `wasm32-wasi` build of **[Vim](https://www.vim.org) 9.2** for the Yore
shell. Real Vim (normal feature set, TUI, +eval / +syntax / +vim9script /
+textobjects), not BusyBox `vi`. `vi` stays the BusyBox applet; `vim` is this
binary.

| | |
|---|---|
| Upstream | `vim` (https://github.com/vim/vim) |
| Version | **9.2.0000** (tag `v9.2.0000`) |
| Target | `wasm32-wasi` (preview1) |
| Toolchain | wasi-sdk 25 (clang 19 + wasi-sysroot) |
| `vim.wasm` | ~3.2 MB, stripped |
| Build opts | `-O2` + `--gc-sections` + `--strip-all`, `--with-features=normal` |
| License | Vim license (see `LICENSE`) |

Layout:
- `vim.wasm` — the committed artifact (the WASI host fetches + compiles it,
  caching the `WebAssembly.Module`). NOT multicall — its sole applet is `vim`.
- `applets.json` — `["vim"]` (the `/bin` mount list + `type`/`which`/completion).
- `build.sh` — reproducible build (self-contained-WASM subvendor; no
  `build.json`, so `vendor/build.sh` skips it — like file/busybox/curl).
- `wasi-compat/` — the editable Vim→WASI port (never hand-edit `vim.wasm`;
  re-run `build.sh`):
  - `wasi_vim_stubs.c` — poll / ioctl(TIOCGWINSZ) over the existing
    `yore.poll_stdin` + `yore.get_winsize` TUI ABI (same as BusyBox vi);
    termios / signals / fork / dlopen no-ops; `chdir(PWD)` at startup;
    `--wrap=stat` (and the `*_time64` aliases) OR 0222 onto `st_mode`
    because WASI filestat has no permission bits. `access(W_OK)` is the
    other half of Vim's readonly check — that one is a host fix
    (directory preopens advertise inheriting `FD_READ`/`FD_WRITE`).
  - `termstub.c` — dummy `tgetent` that returns "unknown", so Vim uses its
    builtin xterm termcap (`++builtin_terms`); `tgoto` interpolates the
    builtin `%i%d;%dH` cursor-address formats.
  - `wasi_extra.h` + `include/` — POSIX headers wasi-libc omits.

**This is a self-contained build** (file/curl/busybox pattern): the committed
`.wasm` runs as-is; the toolchain is only needed to rebuild. Reproduce with
`WASI_SDK=/path/to/wasi-sdk-25.0 vendor/vim/build.sh`.

## Why this shape (and the WASI gotchas)

WASI preview1 is not Linux — no `fork`/`exec`/`pty`, no signals, no termios.
The port:

- **TUI on the existing host ABI.** Arrow-key lookahead and live resize are
  the same `yore.poll_stdin` / `yore.get_winsize` imports BusyBox vi already
  uses. The shell's FULLSCREEN set puts `vim` in raw mode + alt-screen.
- **Builtin termcap, not ncurses.** Configure requires *a* `tgetent`; the stub
  library fails the lookup so Vim falls back to its builtin xterm entries.
  `TERM=xterm` is what ash already exports for fullscreen TUIs.
- **No jobs / `:!` / `:terminal`.** `--disable-channel --disable-terminal`;
  `fork`/`exec`/`system` return `ENOSYS`. Filters and shell escapes are the
  honest gap.
- **No runtime files.** `$VIMRUNTIME` is unset, so `:syntax on` / `:help` /
  colorschemes do nothing until a runtime is mounted. The editor itself
  (motions, visual, vimscript, undo, text objects) does not need it.
- **`VIMINIT`** (set by the WASI runner) turns off swapfiles. `'readonly'`
  is a two-part WASI lie: `stat` mode bits have no write flag (guest
  `--wrap=stat` ORs 0222) and `access(W_OK)` checks the directory
  preopen's inheriting rights (the host now advertises `FD_WRITE`).

Disabled: GUI, X11, NLS, Perl/Python/Ruby/Lua/Tcl, cscope, netbeans,
libsodium, canberra, ACL, gpm.

Vim bakes `$CC`, `$CFLAGS` and `$LDFLAGS` into what `:version` prints, so the
build passes every path inside the `wasi-cc` wrapper and nowhere else
(2026-12-22 rebuild: same tag, same code size, no machine path left).

## Refresh / rebump

Bump `VIM_TAG` in `build.sh`, re-run it, and commit the new `vim.wasm` +
`LICENSE`. If `osdef.sh` starts emitting a wrong `poll()` prototype again, the
post-configure `sed` in `build.sh` is the gate.
