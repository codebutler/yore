# BusyBox for the Yore shell

BusyBox is built from real upstream C source, **not npm**. `busybox.wasm`
provides 145 applets plus the `busybox` multicall command. The previous build
selected just `awk`, `grep`, `sed`, `vi`, and `telnet`. There are now 81 command
names beyond that build and the existing uutils inventory. uutils remains first
in package resolution where both packages provide the same command.

## Enable by default, exclude with evidence

`build.sh` starts with upstream `defconfig`, then `configure.py` enables **every
upstream applet symbol** discovered in upstream's generated `include/applets.h`.
Optional features use upstream defaults. Native linking, debugging options, and
mutually exclusive shell implementations are not blindly turned on.

`exclusions.json` is the only applet exclusion policy. Every entry has a concrete
capability or runtime reason. Do not restore an `allnoconfig` command allowlist,
a hand-written applet manifest, or broad directory-based exclusions. A new
upstream applet is enabled automatically unless explicitly excluded. Compilation
failures need investigation: prefer a small portable fix or disabling only the
unsupported feature. Do not add successful no-op implementations of missing
operations just to make an applet appear functional.

After Kconfig resolves dependencies, the build rejects unknown/duplicate
exclusions, excluded symbols that became enabled again, and applets that were
silently disabled. `busybox.config` records the resolved configuration;
`applets.json` is generated from the compiled table, with `busybox` added as the
multicall entry. Never edit either generated file by hand.

The separate `sh.wasm` intentionally keeps its shell-only configuration. It has
the existing shell process bridge. Ordinary applets use the shared sequential
command runner described below; general fork remains unsupported.

## Rebuild and update

Read [SOURCE.md](SOURCE.md) for the source pin and portability patches. Install
GNU make, a host C compiler, bison, Python 3, and Node.js. Then run:

```sh
WASI_SDK=/path/to/wasi-sdk-25.0 bash vendor/busybox/build.sh
```

Without `WASI_SDK`, the script downloads wasi-sdk 25 for the host's Linux/macOS
architecture. `MAKE`, `JOBS`, and `BUSYBOX_OUT` override the make executable,
parallelism, and output directory. `BUSYBOX_ONLY=1` rebuilds just the applet
binary. `BUSYBOX_WORK` retains a scratch build directory for inspection; use a
fresh directory for each run. Nothing is copied to the output directory until
compilation, configuration, manifest generation, and import validation pass.

To update upstream, change the source pin in `build.sh`, review configuration
changes and each exclusion against the new source, rebuild, and run:

```sh
bun test sdk/system/kernel/internal/wasi/busybox-applets.test.ts \
  sdk/system/kernel/internal/wasi/sh-boot-smoke.test.ts \
  sdk/system/kernel/internal/wasi/terminal-device.test.ts
```

Use the repository-pinned agent-browser to run
`(await import('/scripts/e2e/terminal-busybox.js')).verifyTerminalBusybox()` in a
booted desktop. Run the repository's four CI gates before pushing. Keep this
README, SOURCE.md, and `docs/terminal.md` §23.13 accurate. Keep the committed
`sh.wasm` unchanged when only applet sources/configuration changed; build
timestamps can otherwise create irrelevant binary drift.

## Useful commands and current limits

```sh
busybox --list
find . -type f -name '*.txt'
find . -maxdepth 2 -type f -print0
find . -name '*.bak' -delete
find . -type f -name '*.txt' -print0 | xargs -0 wc -l
find . -type f -name '*.txt' -exec cat '{}' +
patch -p0 < changes.diff
mv before.txt after.txt
env GREETING=hello printenv GREETING
mkdir -p settings; printf 'hello\n' > settings/GREETING
envdir settings printenv GREETING
printf 'example\n' | cryptpw -m sha512
diff -u before.txt after.txt
cat data.gz | gunzip -c
tar -cf files.tar Documents
gzip -c files.tar > files.tar.gz
# Decompression and tar run as separate processes; tar -z needs fork.
gunzip -c files.tar.gz | tar -tf -
du -b Documents
stat -c '%s' photo.png
less notes.txt
cat notes.txt | less
```

- File traversal, filtering, comparison, codecs, calculators, and archive
  creation/extraction run against the normal VFS. `xz`/`lzma` aliases decompress;
  this BusyBox version does not provide their compressors.
- `du -b` reports apparent bytes. Allocated blocks, ownership, permissions, and
  timestamps are not meaningful in the current WASI VFS. `stat` still exposes
  its useful size/type fields. Unsupported `find` metadata predicates are off.
- `/dev/tty` is a runtime character device connected to the process's terminal,
  independently of redirected stdin/stdout. Unmodified `less`/`more` use it for
  keyboard input, including `cat file | less` and `less < file`. Opening it
  without a controlling terminal fails with ENXIO. `vi`, `vim`, pagers,
  `hexedit`, and interactive calculators get raw input.
- `xargs`, `find -exec` (both `;` and `+`), and `env NAME=value command` run
  packaged `/bin` WASI commands sequentially, with inherited descriptors,
  environment and cwd. Each child has fresh WASM memory in the same worker;
  cancellation terminates the whole command. This does not implement `fork`,
  background children, `xargs -P`, arbitrary executable files, or a nested
  `sh -c` interpreter. The interactive shell keeps its existing process bridge.
- `patch`, BusyBox `mv`, and the existing uutils `mv` use standard WASI
  `path_rename`, backed by the live VFS move operation. Files can be replaced;
  directories move with their descendants. Invalid destinations are rejected.
- `envdir` loads variables from a directory's files and runs a packaged command.
  Generic `fchdir()` compatibility restores the original cwd before execution;
  directory descriptors remain path-backed across rename/removal.
- `cryptpw` hashes an argument or a line from stdin; select the algorithm with
  `-m` (upstream defaults to DES). `mkpasswd` stays disabled because its hidden
  password prompt requires terminal echo control and alarm support.
- Linux devices, mount/kernel administration, process inspection, accounts,
  raw/UDP networking, and listening sockets require capabilities outside the
  current WASI host. See the exact exclusions instead of assuming that every
  missing command is impossible forever.
- Network clients share the existing outbound IPv4 TCP bridge. `wget` is HTTP/
  FTP only; use the separately built `curl` for certificate-verified HTTPS.
