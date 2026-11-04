# Vendored BusyBox WASI — source and provenance

| Item | Source |
|---|---|
| Upstream | [BusyBox mirror](https://github.com/mirror/busybox) |
| Version | 1.36.1, tag `1_36_1` |
| Commit | `1a64f6a20aaf6ea4dbba68bbfa8cc1ab7e5c57c4` |
| Toolchain | wasi-sdk 25 (clang 19), host GNU make/compiler/bison |
| Target | wasm32-wasi, WASI Preview 1 |
| License | GPL-2.0, see `LICENSE` |
| Build | `build.sh`, source patches and compatibility C under `wasi-compat/` |

These are source-built binaries. There is no npm BusyBox dependency. Original
upstream is fetched read-only; repository changes belong in codebutler repos.
See [README.md](README.md) for the default-enabled policy, update procedure,
validation, command examples, and limitations.

`busybox.wasm` contains 160 applets; `applets.json` also registers the `busybox`
multicall entry. `configure.py` starts from upstream defaults, enables every
applet, and applies `exclusions.json`. `busybox.config` is the final resolved
configuration. The command manifest comes from the compiled upstream table.
The result is approximately 651 KB, versus roughly 190 KB for the original
five-command build. uutils retains precedence for overlapping names.

`sh.wasm` is the separate ash shell, with builtins, arithmetic, functions,
external commands, redirections, streaming pipelines, and serialized shell
children through the existing host bridge. Its shell-only configuration remains
separate from the applet policy. It includes BusyBox's line editor
(`FEATURE_EDITING`, Tab completion, reverse search, prompt escapes, Unicode
editing; no saved history file), which reads and sets the terminal through sh.wasm's own termios
(`docs/terminal.md` §23.14). See `docs/terminal.md` §23 for the shell architecture and
milestone history; early milestone limitations are not the current contract.

## Local source changes

- `wasi-pwd-chdir.patch`: initialize the emulated C working directory from `PWD`
  for both binaries, so relative paths follow the shell.
- `vi-win-resize.patch`: refresh vi when the host's window size changes without
  POSIX SIGWINCH delivery.
- `telnet-no-xmove-fd.patch`: preserve socket descriptor identity in the shared
  network bridge rather than moving it onto a WASI file descriptor.
- `nc-udp-build.patch`: only build nc's UDP helper for the nc compatibility
  implementation that uses it. The small TCP implementation does not need it.
- `ed-open-flags.patch`: use `O_RDONLY` instead of assuming its numeric value is
  zero, which is false in WASI's fcntl ABI.
- `ash-yore-spawn.patch`, `ash-m3-m4.patch`, `ash-forkshell.patch`, and
  `yore_spawn.c`: the existing ash command, pipeline, redirect, and shell-child
  bridge. They are applied only for `sh.wasm`. `yore_spawn.c` also holds the
  shell's termios (`tcgetattr`/`tcsetattr` reported to the host through
  `yore.tty_mode`) and its `ioctl(TIOCGWINSZ)` (`yore.get_winsize`) for the
  line editor; `wasi_sh_stubs.c`'s cooked-tty termios no-ops are weak so these
  replace them in `sh.wasm` only.
- `ash-lineedit.patch`: a ^C at the line editor's prompt calls ash's own
  `signal_handler(SIGINT)` instead of `raise(SIGINT)`, which under WASI would
  terminate the shell; command-name completion also offers the host's spawnable
  commands (`yore_command_name` in `yore_spawn.c`, from `yore.command_names`).
  Applied only for `sh.wasm`.
- `lineedit-quoted-completion.patch`: Tab completion inside an open `"` or `'`
  writes the name in that quote's syntax and closes the quote on a finished
  name. Upstream backslash-escapes, which is literal inside double quotes.
  Applied only for `sh.wasm`; the applet binary keeps upstream's editor.

`include/` and `wasi_extra.h` supply missing POSIX declarations.
`wasi_stubs.c` and `wasi_sh_stubs.c` contain the original filesystem, identity,
descriptor, signal and termios compatibility surface; fork, execve and
popen still fail. `wasi_vi_stubs.c` supplies input polling and terminal dimensions.
Its generic `yore.poll_fd` import polls opened terminal descriptors as well as
stdin. The WASI host provides `/dev/tty`; upstream pager sources are unmodified.
`wasi_applets.c` adds entropy-backed temporary directory/name creation, truthful
errors for unsupported ownership/device/clock operations, UTC timezone handling,
and a vectored-write adapter so libc's buffered network output reaches the same
socket bridge as `write()`. A link-time wrapper adapts libbb's existing
`spawn_and_wait` boundary to the generic `yore.run_command` import. `execvp`
uses the same facility and exits the old command after successful execution.
No xargs, find, patch, mv, env, envdir or cryptpw source is modified for these capabilities.
The host implements standard WASI `path_rename`; ordinary child commands run
in fresh WASM instances with inherited descriptors, without emulating fork.
`wasi_archive.c` adapts libbb's decoder boundary at link time: upstream decoders
run synchronously with a 64 MiB output limit. `yore.fd_replace` installs a copied,
non-seekable input stream, preserving pipe semantics for nested archive readers.
This enables compressed tar reads, `dpkg-deb`, and `rpm2cpio` without modifying
their sources. Compressed tar creation still requires a separate pipeline.
Generic `fchdir()` compatibility uses `yore.fd_path(fd, buffer, capacity)` to
resolve an open directory, then updates libc's cwd through `chdir()`. The import
returns a UTF-8 byte count (excluding the terminating NUL) or negative WASI errno;
it checks descriptor type and buffer bounds. Directory descriptors use paths,
so this does not add POSIX inode lifetime across rename/removal. `O_NDELAY` maps
to its `O_NONBLOCK` synonym. `cryptpw` uses upstream's built-in crypt algorithms;
only the separate `mkpasswd` applet needs unsupported hidden password prompting.
The compatibility layer also parses ordinary mount-table files and preserves
libc's preopen registry when `dup2` reuses a directory capability's descriptor.
Optional block/floppy geometry declarations let upstream image-file fallbacks
compile; unsupported ioctl requests still fail. `alarm()` aborts with a clear
error if reached, so missing timers never silently remove a timeout. `vfork`
continues to fail with ENOSYS.

`sync` and standard WASI `fd_sync`/`fd_datasync` reach the backing's
commit barrier (`yore.sync` / futex `SYNC`). The live adapter tracks pending
write transactions; a backing without the operation reports an error. VFS
`modifiedAt` crosses the stat bridge in milliseconds and becomes WASI nanoseconds.
The host owns filestat serialization at the standard 40/48/56 timestamp offsets,
correcting the vendored shim's overlapping fields. Access/change times and
explicit timestamp setters are not implemented by this change.

The socket implementation is the same
`vendor/curl-wasi/wasi-compat/yore_net.c` used by curl, linked with BusyBox's
file/TTY compatibility layer and symbol wrappers. It uses `yore.sock_*` imports
for outbound IPv4 TCP. Applets otherwise use standard Preview 1 imports.
`build.sh` validates the import surface and fails on compilation errors; it
skips only BusyBox's GNU-linker recipe and performs the final wasm link itself.

## Verification

`busybox-applets.test.ts` runs the actual binary against the WASI host for
manifest consistency, find traversal/deletion, comparison, compression
round-trips, archive extraction, calculators, sizes, temporary directories and
unsupported-operation behavior. `terminal-device.test.ts` checks independent
terminal I/O through real binaries and workers. `commands.test.ts` exercises
rename, patch application/reversal, xargs parsing/statuses/TTY inheritance,
find execution, envdir cwd restoration and environment inheritance. Crypt hash
vectors cover argument/stdin input and MD5/SHA algorithms. `sh-boot-smoke.test.ts` covers both binary import
surfaces and shell boot. `scripts/e2e/terminal-busybox.js` exercises both shell
backends through real workers, including pipes, redirection and pager input.

The CI rebuild workflow builds both binaries from source on Linux ARM64. Runtime
tests exercise the committed artifacts. Buildability is checked independently of
byte identity because BusyBox includes a build timestamp in its version string.
