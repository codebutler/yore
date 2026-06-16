# Linux (terminal V2) — real linux-wasm kernel, VFS over 9P

> **Status doc — keep this current.** Living record of the V2 Linux effort
> (issue #74): the architecture as built, what's verified, and what remains.
> Update the **Status at a glance** table and **Remaining work** section whenever
> a phase moves. The original 3000-line design spec lived on an unmerged branch
> (`claude/practical-bardeen-ZKwl3`) and never landed; this as-built doc replaces
> it and is what the `docs/linux.md §N` references in the code now point at (see
> the **Section map** at the bottom).
>
> **Last updated:** 2026-06-14 (**#141 — the guest boots a Nix-built userspace.**
> `pc-init` gained a stage-2 handoff: if a read-only `/nix` store (aname=nix) is
> mounted holding a Nix-built busybox, it repoints the userspace at it
> (`--install -s` + `/bin/busybox`,`/bin/sh`,`/sbin/{init,getty,syslogd}` →
> `/nix/store/<hash>-busybox-…/bin/busybox`) and `exec`s it as init — so PID 1,
> the login shell, and the coreutils all come from `/nix/store`. The busybox is
> nixpkgs 1.36.1 cross-compiled to `wasm32-linux-musl` **through nix**, driven by
> our own cc-wrapper (nixpkgs LLVM-18 — the same toolchain that builds sl/ncurses,
> NOT linux-wasm's fake-llvm rig); the only cross-plumbing needed was wrapping
> `ld.lld`→`wasm-ld` (lld's argv0 ELF/wasm dispatch), pinning `HOSTCC` native, and
> baking the guest's kernel UAPI headers into the sysroot. Verified headless
> (`scripts/linux-demo/exec-nixboot.mjs` / `nixos-demo.mjs`): `/proc/1/exe` →
> `/nix/store/…/busybox`. The pc-init handoff ships in `initramfs.cpio.gz`;
> wiring `kernel-service` to actually serve the Nix store to the live Linux app
> is the remaining integration step (today the harness supplies it). · **#139 —
> in-browser-build OOM fixed: host-side
> compiled-Module cache for exec** (`patches/0011-wasm-exec-module-cache.patch` +
> `runtime/kernel-{host,worker}.js`). `binfmt_wasm` no longer maps the whole
> ~57 MB binary into guest memory (one contiguous NOMMU alloc that a real `make`
> — make+sh+clang-driver+clang-`cc1` resident at once — fragments until exec
> OOMs); it streams the file to a host-side `WebAssembly.Module` cache keyed per
> inode, reused by exec reloads and `clone()`'d workers. Fixes the OOM **and**
> the per-exec recompile **without** carving the guest heap — the reverted exec
> arena's fatal flaw (it starved Nix's ~171 MB alloc). The `_make.mjs` repro now
> runs all 10 `cc` compiles rc=0 where the old kernel OOM'd at ~object 8;
> `exec-cc.mjs` (the test the arena regressed) passes. Full design + as-built:
> `docs/linux-exec-module-cache.md`. (Follow-up: the streaming bounce buffer was
> bumped 64K→256K — one 9P Tread per chunk, ~4× fewer round-trips on a first
> exec.) · **#141 — in-guest Nix substitutes host-built wasm packages from a
> committed `file://` binary cache.** A read-only `nixcache` 9P export
> (`js/linux/nix-cache.js`, an HTTP proxy — `baseUrl + relpath` per file, lazy)
> serves a real Nix binary cache; `pc-init` mounts it at `/nix-cache` and points
> `nix.conf` `substituters` at it, so in-guest `nix-store --realise` /
> `nix copy --from file:///nix-cache` pulls a prebuilt wasm32 package over 9P with
> **no build** (verified `scripts/linux-demo/_nixsub.mjs`). The host-side producer
> (a wasm32-linux-musl Nix stdenv + package set) is in progress — see #141. ·
> **Tool-load progress indicator:** the first exec of a big tool (nix.wasm 16MB,
> clang.wasm 57MB) shows a tray/toast `<progress>` while it downloads + compiles
> (`guest-tools.js` reports fetch bytes → `kernel-service.js` activity →
> `js/apps/linux/index.js` → `notifyProgress`); cached execs are instant and show
> nothing. · **Nix is wired into the Terminal app + made
> fast.** Open the Linux app, run `nix build` — no setup: a lazy read-only `tools`
> 9P export serves `nix.wasm` (`js/linux/guest-tools.js`), and `pc-init` mounts it
> into PATH + writes `nix.conf` + makes a writable `/nix`. The same `tools` export
> now also serves **`make`** (pdpmake → `vendor/linux-wasm/make.wasm`, built by
> `scripts/linux-demo/maketool/build.sh`; BusyBox 1.36.1 has no make applet) at
> `/bin/make` — #139 Layer 3 "Step B". pdpmake runs recipes via
> `system()`→`posix_spawn`→`clone(CLONE_VFORK)` (the only spawn mode the wasm
> kernel supports) and recipes use `$()` (the hush command-sub fix); verified
> end-to-end via `scripts/linux-demo/exec-make.mjs`. The same `tools` export also
> serves the **in-guest C toolchain** (#139 Layer 3 "Step C"): `clang.wasm` +
> `wasm-ld.wasm` cross-compile to the guest's own wasm32-linux-musl ABI, with a
> `cc` wrapper (pc-init drops it at `/bin/cc`) and `cc-sysroot.cpio` (the slim
> musl+builtins sysroot it unpacks; built by `scripts/linux-demo/guest-cc/`).
> **Nix builds a C program from source in-guest** — a derivation's builder runs
> `cc -O2 -o $out/bin/prog x.c`, the output registers in the store and runs
> (verified by `scripts/linux-demo/exec-cc.mjs`). All toolchain artifacts are
> lazy: a session that never compiles never downloads the ~87 MB. This is the
> ticket's core goal — "build packages from source" — for compiled C. Perf: bumped 9P `msize`
> 64 KB→512 KB (the kernel transport's `P9_CB_MAXSIZE` cap; big file I/O is 9P
> round-trip-bound) AND rebuilt `nix.wasm` at `-O2` (25 MB→16 MB) — `nix --version`
> ~6 s → 1.5 s. NOTE: per-syscall console tracing in kernel-worker.js is now gated
> off by default (it flooded the tab under Nix's process churn). · **#139 Phase B —
> Nix builds packages from source in-guest, end-to-end.** Real Nix 2.34.7 cross-built
> to `wasm32-linux-musl` now realizes a derivation inside the guest:
> `nix build` → instantiate `.drv` → spawn builder → capture output → register
> in `/nix/store`, verified by reading the built file back (`built-in-guest`).
> Keystone fixes: the wasm/NOMMU kernel can't copy-fork (per-task memory base +
> function table), so Nix's builder spawn is routed onto the `clone(fn,
> CLONE_VM|CLONE_VFORK)` **vfork** path (`scripts/linux-demo/nixbuild/`); musl
> `fork()`'s clone padded to the kernel's 5-arg arity
> (`patches/musl/0007`); kernel `CONFIG_UNIX98_PTYS` + devpts for the builder
> PTY; nix.conf `filter-syscalls = false` (no seccomp) and the default
> `/nix/store` (not a `/nix` chroot store). **busybox `$(…)` command
> substitution now works** (#139): hush's command-sub spawn used `vfork()`,
> which wasm can't do (no return-twice on the structured call stack), so it's
> routed through the same `clone(CLONE_VM | CLONE_VFORK)` path the harness
> already uses for pipes (`patches/busybox/0002-wasm-hush-cmdsub-clone.patch`;
> verified in-guest: `$(echo x)`, piped `$(… | …)`, and nested `$()`). The fix
> also force-exports the host-bridge signal ABI (`__libc_handle_signal` /
> `__set_tls_base`) in the BusyBox link — the refactor exposed that the link
> had been keeping those host-called symbols by gc luck (build.sh injects the
> exports, matching every other guest binary). Remaining fork gap: only
> `setup_heredoc`'s double-`vfork` (heredocs larger than the pipe buffer). The whole `nix.wasm` build is now reproducible from two
> committed scripts — `scripts/linux-demo/nixdeps/build-sysroot.sh` (the 16-lib
> wasm32 dep sysroot, incl. the Layer-2 curl/boost_url/git2-stub deps; clean-room
> verified) and `scripts/linux-demo/nixbuild/build-nix-wasm.sh` (clone+patch Nix
> 2.34.7 → clang-21 -O2 → direct-link 290 objects → strip; link verified to
> reproduce the committed 16 MB binary). Recipe + reproducible port patch:
> `scripts/linux-demo/nixbuild/README.md`.) · (**#139 Gate 0.2** — root-caused the in-guest
> exec SIGILL: the host bridge's user `__indirect_function_table` was a fixed
> 4096 entries (clang.wasm declares ~27k) → instantiate LinkError → SIGILL;
> `kernel-worker.js` now sizes it per-binary from the import section, and
> stubs the `__dlsym_time64` / `__cxa_thread_atexit_impl` weak imports.
> En route: kernel `patches/0006` ARCH_FORCE_MAX_ORDER=15 — NOMMU exec needs
> the whole binary in ONE buddy allocation, so order 10 = a 4MB executable
> cap; plus explicit-export/gc/strip link flags shrank clang.wasm 102→57MB) ·
> (**#210** — the guest clang/lld asset is now
> recipe-keyed (`clang-guest-<sha12>-<recipe>-<variant>.tar.zst`) and
> `build.sh guest-clang` restores it instead of rebuilding on a key hit, so a
> probe-only push runs `linux-wasm-clang.yml` in ~10 min) ·
> (**Terminal-owns-windows split**: the Linux app
> now owns NO windows — it's the kernel service + tray, publishing an
> `openConsole()` intent that Terminal's new `linux` session provider reaches
> via `loadAppModule` (network-style boot-on-demand; docs/terminal.md §23.8).
> All terminal windows are `app:"terminal"`; `openWith` is now
> `{ shell }`-based; kernel Shut Down hangs up attached tabs via
> `makeConsoleSession.hangup()`) · (close-crash fix: `makeConsoleSession.kill()`
> now detaches its console `onData` subscriptions before the `onKill` hook, so
> the Ctrl-D-induced shell respawn output backlogs for the console's next
> tenant instead of writing into the just-disposed renderer — closing a Linux
> terminal window crashed Ghostty with "Terminal has been disposed") ·
> (#199: the pinned LLVM *source* is now cached on
> the `linux-wasm-toolchain` release as `llvm-src-<sha12>.tar.zst` — restored by
> `ensure_llvm_src`, self-populating on a miss in CI; the MCP-dispatch-403 fact
> is now dated in the escape-hatch section) · (**#139 Gate 0.1 PASS** — the C++ runtime works
> in-guest: `build.sh cxx` builds libc++/libc++abi (hermetic static, hidden
> visibility, wasm EH via `patches/llvm/0001` + the `Unwind-wasm.c` shim) for
> `wasm32-linux-musl`; `linux-wasm-cbcpp.yml` builds + commits `cbcpp.wasm`
> from a token-less session; `scripts/linux-demo/exec-cpp.mjs` verifies
> static-init/iostreams/heap/RTTI/exceptions+unwinding/TLS/pthreads/std::thread
> in-guest. Root-caused and fixed en route: **`patches/musl/0005`** — the wasm
> port gave child threads no LLVM TLS block (their `__tls_base` aliased the
> `struct pthread`; only "worked" while `__musl_tp` was the program's sole TLS
> var at offset 0), so any threaded program with real TLS exited/corrupted;
> threads now get a real `__wasm_init_tls`'d block (initramfs rebuilt; smoke +
> threads suites green). Host bridge additions: `env.__cpp_exception` wasm-EH
> tag + `logAPIs` no-op for exec'd programs.) · (+ #118 root-caused & fixed: 4K kernel-stack
> overflow → `patches/0005` 16K stacks + stack-end canary) · added the
> **Known guest gaps** section + the **`scripts/linux-audit/` syscall-arity
> audit** and **`applet-sweep.mjs`** runtime detector (#137); the audit found a
> confirmed live panic — stdio append mode (`fopen "a"`) issued a 2-arg `fcntl`
> against the kernel's 3-arg `sys_fcntl64` — **fixed by `patches/musl/0004`**
> (initramfs rebuilt via the new `linux-wasm-userspace` workflow on the #129
> toolchain cache; repro verified green + a 397-applet sweep with zero
> panics) · #129 closeout: CI kernel-rebuild escape hatch docs + the
> path-filtered `linux-smoke.yml` PR gate. · **landed:** the #74 V2 vertical slice
> (PRs #96–#103, on `main`) + the §13.1 app — multi-tty + /Ctl desktop control
> (#105) + **TIOCSWINSZ** resize (stacked) + the **#108/#118 "Aiee" panic fully
> fixed** (kernel `patches/0004` forces single-CPU; `patches/0005` 16K stacks)
> + **Phase C done** (a non-BusyBox program, built from C via the
> `wasm32-linux-musl` recipe, runs from the 9P VFS) + **Phase E/N1 done** —
> multi-mount 9P (per-connection `cid` from `trans_cb` through the ring to a
> per-connection server) + a read-only content-addressed `/nix` store; a program
> runs from `/nix/store` over 9P (concurrent with `/mnt/pc`), verified headless
> (`exec-prog-nix.mjs`) + **N2 gates open** — pthreads work (musl clone-varargs
> fix) and POSIX file locking works on ramfs + 9P (`CONFIG_FILE_LOCKING` +
> server `Tlock`/`Tgetlock`), `threads.mjs` + **utmp session accounting**
> (getty→login per console + musl patched with file-backed utmpx, so
> `wall`/`who`/`w` work across the multi-tty consoles — `wall.mjs`) ·
> **verified headless** in Chromium.
>
> **#74 is the foundation and is considered done** — the kernel, the 9P VFS
> bridge, multi-tty + desktop control, exec-arbitrary-wasm (Phase C), the N1
> `/nix` store mount, and the N2 gates (pthreads + file locking). **The Nix port
> proper — running real Nix in-guest and building packages from source — is split
> out into its own effort: #139.** (A brief detour that reimplemented Nix's
> install path in JS — NAR/narinfo/nixbase32/sig/xz/cache-client — was merged in
> #138 and then **reverted**: real Nix does all of that itself in C++, so the JS
> version was dead weight. #139 ports the Nix binary instead.)

## What it is

V2 of the terminal effort: a **real Linux kernel** running inside pc, on the
*same* VFS and the *same* terminal app as V1 (#73, the WASI/uutils shell, which
ships as-is). The kernel is [linux-wasm](https://joelseverin.github.io/linux-wasm/)
— Linux compiled to WebAssembly as an *architecture port* (not emulation), so
real `fork`/`exec`/`clone` exist and the WASI fork/exec wall V1 engineers around
simply isn't there. BusyBox+musl userspace, xterm.js console, one Web Worker per
task over a shared `WebAssembly.Memory`.

pc's VFS is mounted into Linux at `/mnt/pc` over **9P** (the in-kernel `v9fs`
client, answered by a JS 9P2000.L server backed by `vfs.*`), so real Linux tools
read/write the *same files* Filer and the V1 terminal see.

**The whole thing is a PoC** — performance and process isolation are explicitly
out of scope (per #74).

## Status at a glance

Phases A–E are from issue #74. ✅ done · 🟡 partial · ⬜ not started.

| Phase | Goal | State | Notes |
|---|---|---|---|
| **A** | Boot Linux in a window | ✅ | Boots to `~ #` in a Terminal window via `LinuxSession`; reuses the V1 terminal app. §13.1 **singleton kernel service + tray + multi-tty** + **TIOCSWINSZ** resize done: one kernel, one hvc console per window, survives-close, New Terminal / Shut Down, and the guest tty tracks the window size. Each console boots a **getty → login (autologin root) chain that records the session in `/var/run/utmp`** (musl patched with a file-backed utmpx — `patches/musl/`), so `wall` broadcasts across terminals and `who`/`w`/`users`/`last` report real sessions (`wall.mjs`). Runs strictly single-CPU (`maxcpus=1` + kernel `patches/0004` pins user tasks to the boot CPU) with **16K kernel stacks + stack-end canary** (`patches/0005`), which **fully fixes the #108/#118 "Aiee" panic** — the residual was a 4K kernel shadow-stack overflow; 8 concurrently-hammering terminals now survive (`stress8.mjs`). |
| **B** | Mount VFS over 9P | ✅ | `ls /mnt/pc` shows pc's real mount tree; reads + **writes** verified end-to-end — `echo … > /mnt/pc/Home/x` (create), `>` (O_TRUNC overwrite), and `>>` (append) all round-trip to the real IndexedDB VFS (`scripts/linux-demo/writes.mjs`). Full codec→server→transport→ring→host-call + kernel `trans_cb`. |
| **C** | Host-instantiated `exec` (`cb_exec`) | ✅ | Done. `fs/binfmt_wasm.c` + the host bridge instantiate *any* PIC-wasm (dylink.0); the 9P server reports VFS files executable. Verified **end-to-end with a non-BusyBox program** — `cbhello`, built from C via the `wasm32-linux-musl` recipe (`scripts/linux-demo/cbhello/build.sh`) and exec'd from the 9P VFS (`exec-prog.mjs`). The reusable build recipe seeds Phase E's stdenv. |
| **D** | Desktop control files (open/clipboard/notify) | ✅ | Wired into the live app (PR #105): the Linux app injects desktop seams and `boot.js` mounts `/Ctl` over 9P (`js/linux/ctl-mount.js`). `echo calc > /mnt/pc/Ctl/open` launches a pc app, `cat /mnt/pc/Ctl/clipboard` reads pc's clipboard, `echo … > /mnt/pc/Ctl/notify` posts a toast (`js/notify.js`). |
| **E** | Nix ladder (N0→N4) | 🟡 → **#139** | **N0 ✅ N1 ✅** — a read-only content-addressed `/nix` store mounts beside `/mnt/pc` (multi-mount 9P by per-connection `cid`) and a program runs from its store path (`exec-prog-nix.mjs`). **N2 gates ✅** (`threads.mjs`): pthreads (musl clone-varargs fix) + POSIX file locking on ramfs/9P (`CONFIG_FILE_LOCKING` + `Tlock`) — both needed by Nix (sqlite store DB + clang). **The Nix port proper is #139** — port real Nix (C++) to run in-guest on `wasm32-linux-musl` and build packages from source; the first gate is a C++ toolchain (`libc++` + `clang`) running in-guest. (Do **not** reimplement Nix's internals in JS — that detour was reverted; see the header note.) |

**Dependency:** #72 (cross-origin isolation → `SharedArrayBuffer`) — satisfied
(dev-server sends COOP/COEP; GitHub Pages gets it via `coi-serviceworker.js`).

## Architecture — the request path

One `ls /mnt/pc/Home` from inside Linux traverses the whole stack. Nothing is
stubbed:

```
BusyBox  ls
  → v9fs                              (in-kernel 9P client, stock)
  → trans_cb.request()               vendor/linux-wasm/patches/0001-9p-trans_cb.patch
  → wasm_driver_9p_request()         host import (the only line of C we add to 9P)
  → js/linux/ninep/host-call.js      copies the frame out of kernel memory,
                                     drives the ring, blocks the task-worker
  → js/linux/ninep/ring.js           SAB ABI: doorbell + N request/reply slots
  → js/linux/ninep/transport.js      run(): Atomics.waitAsync loop on MAIN thread
  → js/linux/ninep/server.js         9P2000.L decode → one vfs.* call → encode
  → js/vfs/*                         the real IndexedDB-backed VFS
```

The **key inversion**: the 9P server runs on the **main thread** (via
`transport.run()`'s non-blocking `Atomics.waitAsync` loop), because the real
`js/vfs` is `window`-bound and can't run in a Worker. It's the kernel's
**task-workers** that block (on the ring's reply word via `Atomics.wait`), never
the UI thread. 9P **tags** multiplex concurrent tasks; **qids are interned from
VFS inodes** so they're stable across rename.

## Component reference

### JS 9P stack — `js/linux/ninep/`
| File | Role |
|---|---|
| `protocol.js` | Schema-driven 9P2000.L wire codec (encode/decode). Pure, dependency-free — no standalone JS 9P lib exists, so we wrote one. |
| `server.js` | `createNinePServer({ vfs })` (or `{ exports: { "/": vfs, nix: storeVfs } }`) — one handler per message → a plain `vfs.*` call; inode→qid interning; honors `O_TRUNC` on `Tlopen`. **Multi-connection** (Phase E/N1): `handle(bytes, cid)` keys per-connection state (negotiated msize + fid namespace) by a connection id, and `Tattach` selects a backend by `aname` — so several guest mounts (`/mnt/pc`, `/nix`) share one `trans_cb` ring without colliding fids or clobbering msize. `cid` defaults to 0 (single mount = today's behavior). Byte-range locks (`Tlock`/`Tgetlock`) always grant / report no conflict — v9fs arbitrates locks locally first, so with one client per export that's correct (sqlite needs this; v9fs emulates `flock` as a whole-file POSIX lock). No app-specific special-casing. |
| `mem-vfs.js` | In-memory implementation of the async typed-record VFS API, so the request path runs headless under `bun test`. |
| `ring.js` | The SAB ABI both sides pin: a doorbell + N request/reply slots; the client frees a slot only after reading its reply. Each request slot also carries a `cid` word (connection id = which guest mount) so the server can isolate per-mount state (Phase E/N1). |
| `transport.js` | The 9P-server loop. `serviceOnce()` drains slots and dispatches `server.handle(bytes, cid)` (cid read from the slot); `run()` sleeps on the doorbell via `Atomics.waitAsync`. |
| `host-call.js` | `wasm_driver_9p_request(cid, …)` — the import the kernel calls. Copies the frame out of kernel memory, drives `ring.clientRequest(frame, cid)` (blocking the task-worker), copies the reply back (grow-safe). `cid` is the per-mount id `trans_cb` assigns. |
| `nix-store.js` | `createNixStore(packages)` — a read-only, content-addressed store VFS for `/nix` (Phase E/N1). Hashes each package's contents (SHA-256 → Nix base32) into a `<hash>-<name>-<ver>` store-path dir; mutations reject EROFS. Built on an in-memory `MemVfs` tree. Registered as `boot.js`'s `nix` 9P export (`opts.nixStore`) and **verified e2e** (`scripts/linux-demo/exec-prog-nix.mjs`: mount at `/nix`, run `cbhello` from its store path, concurrent with `/mnt/pc`). The `pc-init` boot-time `/nix` mount is the remaining polish; OPFS persistence is an N2.5 concern, once substitution writes store paths. |

### Desktop bridge — `js/vfs/backends/ctl-device.js`
A synthetic "device" VFS backend (Plan 9 control-file style): **read generates,
write acts.** `installDefaults(seams)` wires `open`/`clipboard`/`notify` from
injected desktop seams; `js/vfs/index.js` `readBlob()` delegates to
`backend.fs.readBlob(sub)` so device reads compute fresh. The 9P server stays a
pure bridge — side effects live in the node handler. **Wired into the live app**
(Phase D): `js/linux/ctl-mount.js` (`withCtlDevice`) composes it onto the real
`js/vfs` for the Linux 9P bridge (routing `/Ctl/*` to the device, surfacing it in
the root listing), and the Linux app injects the desktop seams — `openApp`,
`openEntry`, the `js/clipboard.js` mirror, and the `js/notify.js` toast.

### Boot + session — `js/linux/`
| File | Role |
|---|---|
| `boot.js` | `bootLinux({ vfs, onData })` — compiles `vmlinux.wasm`, loads the initramfs, creates the ring, runs the 9P server on this thread, and spawns the kernel host with the ring wired in. Returns `{ write, onData (via opts), kill }`. |
| `session.js` | `makeConsoleSession(con, { onKill })` — adapts one `boot.js` console to the V1 `TerminalSession` seam (`{ write, onData, resize, kill, hangup }`). `kill()` detaches every `onData` subscription **before** running `onKill`, so post-kill console output (the Ctrl-D shell respawn) backlogs for the next tenant instead of hitting a disposed renderer. `hangup(text?)` is the server-side close (kernel Shut Down with the tab still attached): deliver a final "[Linux has shut down]" notice to the renderer, then `kill()`. `resize()` propagates TIOCSWINSZ via `__hvc_resize`. `openLinuxSession()` is the standalone boot-console-0 path (demos/tests); the app shares one kernel via `kernel-service.js` (which tracks live sessions and hangs them all up in `shutdown()`). |

### The app — `js/apps/linux/`
`manifest.js` registers **Linux** (`px-terminal`, category `tool`). `index.js`
IS the kernel service and owns **no windows**: it holds the singleton
`createKernelService` + tray icon (which keeps the registry record alive), and
publishes an **`openConsole()` intent** — boot-on-demand, next free hvc console
as a `TerminalSession`, throws when all are in use. The Terminal app's `linux`
session provider (docs/terminal.md §23.8) reaches it via
`loadAppModule("linux")` — the network-service auto-connect pattern (first use
boots kernel + tray; later tabs share it). Every terminal window is
`app:"terminal"`; launching Linux from the Start menu / tray just calls
Terminal's `openWith({ shell: "linux" })`. Tray "Shut Down" →
`quitApp("linux")` → `kernel.shutdown()`, which **hangs up** still-attached
tabs ("[Linux has shut down]") — the Terminal windows stay open, like a
dropped ssh session.

### Kernel + vendored artifacts — `vendor/linux-wasm/`
Two committed artifacts pc loads as-is (`build.sh` only regenerates them):
`vmlinux.wasm` (5.7 MB — Linux 7.0 wasm arch port **with `trans_cb` built in**)
and `initramfs.cpio.gz` (660 KB — BusyBox 1.36.1 + musl 1.2.5 + `pc-init`).

What pc adds on top of upstream:
- **`patches/0001-9p-trans_cb.patch`** — `net/9p/trans_cb.c`, a `p9_trans_module`
  named `cb` whose `.request()` calls the single host import
  `wasm_driver_9p_request` (+ `Kconfig`/`Makefile`, `CONFIG_NET_9P_CB`). Mirrors
  the in-tree console driver `drivers/tty/hvc/hvc_wasm.c`. Built-in (`=y`), not a
  loadable module — wasm can't load `.ko`.
- **`patches/0007-wasm-binfmt-no-brk-slack.patch`** (#139 Gate 0.2) — the
  guest heap-corruption root cause: `binfmt_wasm` pointed brk INTO the
  process-stack mapping (`end_brk = start_stack`), so musl mallocng's
  brk-allocated metadata and the stack scribbled over each other in any
  allocation-heavy program. Zero brk slack now; mallocng's mmap fallback is
  the supported NOMMU path. Repro: cbcpp's `CBCPP_MALLOC_STRESS` diagnostic.
- **`patches/0006-wasm-force-max-order.patch`** (#139 Gate 0.2) — exposes the
  standard `ARCH_FORCE_MAX_ORDER` knob in `arch/wasm`. NOMMU exec
  (`binfmt_wasm` → `do_mmap_private`) loads the whole binary into ONE
  contiguous buddy allocation, so the default max order 10 (4MB) was a hard
  executable-size cap — fatal for a real compiler binary. pc's build sets
  order 15 (128MB blocks) via `configure_kernel`.
- **`pc.config`** — `CONFIG_NET` / `NET_9P` / `NET_9P_CB` / `9P_FS`, plus
  `CONFIG_ARCH_FORCE_MAX_ORDER=15` (see `patches/0006`).
- **`patches/musl/0001-clone-varargs-tls-ctid.patch`** — musl's wasm `clone()`
  wrapper dropped the variadic tls/ctid tail unless `CLONE_CHILD_SETTID` was
  set, so pthreads ran with TP=0; consumed positionally now (landed with #130,
  renamed into `patches/musl/` here).
- **`patches/musl/0002-utmp-file-backed.patch`** — musl deliberately stubs the
  whole utmp API out (`getutxent()` always NULL, `_PATH_UTMP=/dev/null/utmp`),
  which made BusyBox `wall`/`who`/`w`/`last` silent no-ops. The patch implements
  the classic glibc file semantics over `/var/run/utmp` (sequential getutxent,
  pututxline overwrite-last-read-slot/search/append — the exact contract
  BusyBox's `libbb/utmp.c` depends on) and points `_PATH_UTMP`/`_PATH_WTMP` at
  real files. Applied by `build.sh` on top of the harness's own musl wasm patch.
- **`patches/musl/0003-setxid-exact-syscall-arity.patch`** — musl's `__setxid()`
  always issues a 3-arg syscall; on wasm, syscalls are typed indirect calls, so
  invoking 1-arg `sys_setuid` (or 2-arg `sys_setreuid`) that way is a signature
  mismatch → kernel-mode trap → the "Aiee" panic. Dispatches by `nr` with exact
  arity. Found because `login`/`su` (any credential change) panicked the kernel;
  bare shells never call set*id, which is why multi-tty never tripped it.
- **`patches/musl/0005-wasm-per-thread-llvm-tls-block.patch`** (#139 Gate 0.1)
  — the wasm port had no per-thread LLVM TLS: `TP_ADJ(p)=p`, so a child's
  `__tls_base` pointed at its `struct pthread`, and `__pthread_self()`
  (reading the `__musl_tp` thread_local) only worked because `__musl_tp` was
  the program's sole TLS variable, aliasing the `self` field at offset 0.
  Linking anything with real TLS (the C++ runtime) moved it → child
  `pthread_self()==0` → musl's lone-thread check `exit(0)`d the process, and
  the child's thread_locals scribbled over its pthread struct. Now
  `pthread_create` reserves a real TLS block below the struct (sized by the
  final module's linker-synthesized `__tls_size`/`__tls_align`, so the
  precompiled libc adapts per program), passes it as the clone TLS arg, and
  the child `__wasm_init_tls`'s it + sets `__musl_tp` before any TLS access.
- **`patches/llvm/0001-wasm-eh-init-primary-exception.patch`** (#139 Gate 0.1)
  — backport of the post-18 upstream fix: LLVM 18 added
  `__cxa_init_primary_exception` without the wasm dtor-returns-this
  signature, breaking the libc++abi build under wasm EH. Applied by
  `build.sh`'s `ensure_llvm_src` (the `cxx` step) onto the pinned LLVM tree.
- **`runtime/kernel-worker.js` user-exec imports** (#139 Gate 0.1 + 0.2) —
  exec'd programs may import `env.__cpp_exception` (the C++ wasm-EH tag;
  wasm-ld imports rather than defines it under `-shared`), `env.logAPIs` (a
  debug hook from the harness musl hacks; no-op), `env.__dlsym_time64`
  (musl's dlsym time64 redirector; stub returns NULL = not found, the
  static-link answer) and `env.__cxa_thread_atexit_impl` (libc++abi's
  preferred thread_local-dtor hook; stub means thread_local dtors don't run
  at *thread* exit — fine until in-guest tools leak per-thread state).
  Everything else must resolve at link — `scripts/linux-demo/cbcpp/build.sh`
  enforces the import surface at build time. The imported
  `__indirect_function_table` is **sized per-binary** from the import
  section's declared initial (floor 4096) — a fixed-size table fails
  instantiate for anything big (clang.wasm declares ~27k entries), which
  surfaced as instant SIGILL on exec.
- **Host-side compiled-Module cache** (#139 tasks #11+#12,
  `patches/0011-wasm-exec-module-cache.patch` + `runtime/kernel-host.js` +
  `runtime/kernel-worker.js`) — `binfmt_wasm` streams the user binary to the
  host instead of `vm_mmap`-ing the whole thing into guest memory (the
  in-browser-build OOM: a 57 MB contiguous NOMMU alloc that `make`'s concurrent
  resident binaries fragment away). The host (`kernel-host.js`) compiles each
  binary once into a `WebAssembly.Module`, caches it in a main-thread `Map`
  keyed by an opaque per-inode `key`, and hands the (structured-cloneable)
  Module to exec reloads (same worker, `loaded_module`) and `clone()`'d task
  workers (attached to their `init` message) — never a shared-memory byte range.
  A task worker answers `binfmt`'s `wasm_exec_cached(key)` synchronously from a
  shared, append-only SAB key-set (`module_keys`, written only by main). New
  kernel host imports: `wasm_exec_cached` / `wasm_exec_chunk` /
  `wasm_exec_compile`; `mm->start_code` carries the key (not an address). This
  is the robust replacement for the reverted exec arena (which fixed the OOM but
  starved Nix's heap). Design + as-built + the arena post-mortem:
  `docs/linux-exec-module-cache.md`.
- **`pc-init`** — the initramfs `/init`: `mount -t 9p -o
  trans=cb,version=9p2000.L,msize=65536,aname=/ cb /mnt/pc`, seed
  `/etc/passwd` + `/etc/group` + empty `/var/run/utmp` + `/var/log/wtmp`, write
  an inittab running a throttled file-backed `syslogd` (`/var/log/messages` —
  no `-C`: shm needs SYSVIPC which this kernel lacks, and a dying respawn line
  storms unthrottled BusyBox init) + `getty -L -i -n -l /bin/autologin 0 hvcN`
  per console (autologin = `exec login -f root`, so each console still
  boots straight to a shell but the session is **registered in utmp** on the
  way — that's what `wall`/`who` walk), then `exec /sbin/init`.
- **`runtime/kernel-host.js` + `kernel-worker.js`** — the JS host that loads the
  kernel (main-thread orchestrator + one Web Worker per task), **adapted from
  linux-wasm's GPL `runtime/`**. pc's additions (marked in-file) thread the SAB
  9P ring into each task worker. `kernel-host.js` loads workers via
  `js/make-worker.js`'s `createModuleWorker` (a Blob shim) so module workers
  survive `coi-serviceworker` on GitHub Pages.

**Pinned provenance** (the exact commits the committed artifacts were built from):

| Component | Upstream | Commit |
|---|---|---|
| Build harness | `joelseverin/linux-wasm` (`master`) | `3103d5c` |
| LLVM (patched) | `joelseverin/llvm` (`wasm-18.1.2`) | `30dfc8f` |
| Kernel | `joelseverin/linux` (`wasm-7.0`) | `039e5f3` |
| musl | `git.musl-libc.org/musl` (`v1.2.5`) | `7fd8de8` |
| BusyBox | **`github.com/mirror/busybox`** (`1_36_1`) | `f236fb2` |

> BusyBox is the GitHub mirror, not `git.busybox.net` (that host's TLS cert is
> expired). GPL-2.0; `vendor/linux-wasm/LICENSE` is the kernel's COPYING.

Rebuilding needs a toolchain **not in the default cloud container** (patched
LLVM 18 + kernel build, like `vendor/doom`/`vendor/wren`). See
`vendor/linux-wasm/SOURCE.md` for the exact prereqs and `build.sh` invocation.
Since #129 the toolchain no longer has to be compiled per session: the
manual-dispatch workflow `.github/workflows/linux-wasm-toolchain.yml` caches
the patched LLVM as a release asset (keyed by the LLVM pin), `build.sh`
restores it automatically, and `build.sh kernel|userspace|initramfs` scope a
rebuild to the layer that changed (a userspace-only change needs kernel
*headers*, not a vmlinux compile; a `pc-init` tweak is a seconds-long repack).

**First check for an installed toolchain — prefer a LOCAL build.** If the
toolchain install tree already exists on disk
(`$LW_WORK/ws/install/llvm/bin/clang`), `ensure_llvm` short-circuits (build.sh:193)
and a local `build.sh kernel` / `build.sh userspace` reuses it — no asset fetch,
no credentials, no LLVM rebuild (~5 min clean / ~10–15 s incremental for the
kernel). This is the preferred path whenever the toolchain is present (e.g. a
dev machine that has built before); the CI escape hatch below is only for a
session that has nothing installed. Point `LW_WORK` at the install tree.

**Rebuilding a kernel from a session with NO local toolchain — the CI escape hatch.**
`build.sh`'s automatic toolchain restore only works when it can reach the
release asset, i.e. `gh` is authed or `GITHUB_TOKEN` is set. A bare cloud/web
session with nothing installed has neither, and its git proxy speaks only the
git protocol (no HTTPS asset fetch), so the restore — and therefore a local
`build.sh kernel` from scratch — is impossible there. The GitHub MCP integration can't paper over it either: it gets
a 403 dispatching `workflow_dispatch` (verified live 2026-06-11 — the session
carries `actions_run_trigger`, but the integration token lacks the permission:
"Resource not accessible by integration". Re-test cheaply before re-litigating
if the integration's permissions ever change). **Do NOT fall back to building LLVM
from source** — `build.sh` now hard-errors on a cache miss rather than
silently sinking ~2h into a source build (explicit `LW_LLVM_FROM_SOURCE=1`
required, intended for credentialed humans only; an agent session should
never set it). The self-service path is to let CI do the build:

- Write `vendor/linux-wasm/.rebuild-request` and push it on a `claude/**`
  branch. That path-filtered push triggers `.github/workflows/linux-wasm-kernel.yml`,
  which restores the cached LLVM, runs `build.sh kernel`, and commits the
  resulting `vmlinux.wasm` **back to the same branch** (a CI bot commit, made
  with `GITHUB_TOKEN`, which by design does not re-trigger the workflow). A
  full build lands in ~12 min; pull the branch once the run is green.
- The request file is line-oriented options. The only one today is
  `drop_patches=<space-separated prefixes>` (e.g. `drop_patches=0005`), which
  **deletes** the matching `patches/<prefix>*.patch` before building, to
  produce an **A/B diagnosis kernel** (used to isolate the #118 stack-overflow
  root cause by building the small-stack variant). Variant builds are committed
  with a `[VARIANT: … — diagnosis build, do not ship]` marker in the message;
  restore the shippable artifact with
  `git checkout <real-build-sha> -- vendor/linux-wasm/vmlinux.wasm`.
- `workflow_dispatch` is also wired for a human to run it from the Actions UI.
- The same pattern extends to other expensive artifacts: pushing the workflow
  file itself from a session works (the git proxy accepts
  `.github/workflows/**`), so a session can add a path-filtered build-and-
  commit-back workflow for new artifact kinds.
  `.github/workflows/linux-wasm-cbcpp.yml` (#139 Gate 0.1) is the first:
  push to `scripts/linux-demo/cbcpp/{cbcpp.cpp,build.sh}` or
  `vendor/linux-wasm/build.sh` on a `claude/**` branch → CI restores the
  cached toolchain, runs `build.sh cxx` (libunwind + libc++abi + libc++ for
  `wasm32-linux-musl`, from the pinned LLVM *source* — cached separately as
  `llvm-src-<sha12>.tar.zst` on the same release, since the toolchain asset
  holds only the install tree; a miss depth-1-fetches and re-uploads, #199),
  builds `cbcpp.wasm`, and commits it back to the branch.
  `.github/workflows/linux-wasm-clang.yml` (#139 Gate 0.2) extends it to
  artifacts too big to commit back: it cross-builds clang + lld to the guest
  ABI (`build.sh guest-clang`), uploads
  `clang-guest-<sha12>-<recipe>-<variant>.tar.zst` to the rolling release, and
  runs the in-guest `clang --version` probe
  (`scripts/linux-demo/exec-clang.mjs`) inside the job — a token-less session
  reads the GO/NO-GO verdict from the job log rather than pulling the asset.
  The asset key folds in a hash of the build recipe + llvm/musl patches
  (#210), and `build.sh guest-clang` restores the asset instead of rebuilding
  on a key hit (skipping the toolchain/userspace/cxx prerequisites — the
  probe needs nothing from the sysroot), so probe-only pushes finish in
  ~10 min while recipe/patch edits self-invalidate and rebuild.

This is a workaround for the session-environment limitation, not the preferred
loop — when a toolchain restore *can* run locally (token present), a direct
`build.sh kernel` is faster and doesn't churn the branch with bot commits.

## Testing

- **Headless `bun test`** covers the JS↔kernel contract: the 9P codec, the
  VFS-backed server, the ring + transport loop (incl. a real cross-thread futex
  round-trip in a Worker), `host-call` marshalling, the `/Ctl` device + an
  end-to-end run through the real 9P server. These are the `js/linux/ninep/*.test.js`
  and `js/vfs/backends/ctl-device.test.js` files. (Whole suite: 560 pass / 0 fail.)
- **Booting the kernel needs a browser** — SMP bringup deadlocks under Bun but
  works in headless **Chromium** (pc's real target). `scripts/linux-demo/run.mjs`
  serves the repo with COOP/COEP, boots `vmlinux.wasm`, runs `ls`/`cat` against
  `/mnt/pc`, and fails unless real files come back over 9P. `index.html` boots
  over a seeded `MemVfs`; `realvfs.html` boots over the **real** `js/vfs`.
- **`scripts/linux-demo/smoke.mjs` is the cheap default loop (#129)** — one
  kernel boot (over the real `js/vfs`), then mount + read + write/append + `ls`
  assertions in sequence, instead of paying a 30–60s boot per test. It caught
  the multi-export regression where the 9P server's `{vfs,root}` duck-typing
  mistook the `js/vfs` module namespace (which exports a `vfs` aggregate) for a
  wrapper and silently served a backend without `readBlob` — every `Tread` came
  back empty (`cat: ENODATA`, appends zero-filled). Fixed in
  `ninep/server.js` `addExport` + locked by a `server.test.js` regression test.
- **Console input gotcha:** batching several command lines in one
  `__sendInput()` can drop everything after the first newline under newer
  Chromium builds — send one command per prompt (`run.mjs`/`smoke.mjs` do).
- **Wasm-trap capture** (`scripts/linux-demo/debug.mjs`, #129): the harness
  scripts dump the full `[pageerror]` stack + the browser-console tail on any
  trap, and `DEBUG=1` streams the console live — kernel-mode wasm traps (the
  "Aiee" class) name the faulting function only in the page console, never in
  the guest transcript.
- **Multi-tty is verified headless** — `scripts/linux-demo/multitty.mjs` boots one
  kernel, opens three hvc consoles, and asserts each shell is independent (a
  distinct marker + `tty` per console shows only in its own console). PR #105's
  desktop screenshots show two Linux terminals (`/dev/hvc0` + `/dev/hvc1`) on one
  kernel. The "Aiee, killing interrupt handler!" panic (#108) is **fixed for
  realistic use** by `patches/0004` (force single-CPU); a residual remains only
  under synthetic extreme concurrency — see §1.
- **utmp accounting + `wall` are verified headless** — `scripts/linux-demo/wall.mjs`
  boots one kernel, opens three consoles, asserts `who` lists the root sessions
  on hvc0/1/2 (recorded by the getty→login chain through musl's file-backed
  utmpx), then runs `wall` on console 0 and asserts the broadcast lands on
  consoles 1 AND 2. (The message goes through a file — `wall /tmp/m` — because
  `echo … | wall` is a pipe-of-a-builtin, which the NOMMU fork wall forbids.)
- **/Ctl verified** — `js/linux/ctl-mount.test.js` (6 tests) locks the composite
  routing headless; in the live desktop, `echo calc > /mnt/pc/Ctl/open` opens Calc
  and `echo … > /mnt/pc/Ctl/notify` pops a toast (PR #105 screenshots).
- **The committed artifacts are real builds** — the single-console kernel
  (2026-06-09), the **multi-console rebuild** (2026-06-10: 8 hvc lines +
  devtmpfs, PR #105), and the **utmp userspace rebuild** (2026-06-11:
  `initramfs.cpio.gz` only — musl file-backed utmpx + exact-arity set*id +
  getty/login/syslogd inittab; `vmlinux.wasm` untouched/byte-identical).
  `build.sh` re-runs on a patched tree without re-applying (kernel set is
  all-or-nothing; musl per-patch). (An earlier `writes.mjs` append failure seen
  during this work was fixed by #130's kernel/lock changes — it passes on the
  merged tree.)

## Remaining work

In rough dependency order.

### `make_task_dead` "Aiee" panic (#108 + #118) — root-caused and fixed
The kernel used to panic with **"Aiee, killing interrupt handler!"** during busy
sessions. Two stacked causes, both fixed:

- **How the symptom forms** (common to both): any **kernel-mode wasm trap** is
  reported through `arch/wasm`'s `do_exception()` → `irqentry_nmi_enter()` (NMI
  context) → `make_task_dead()`, which hits its `in_interrupt()` guard → the
  "Aiee" panic. The trap itself was a memory-OOB while reaping an exited child:
  `free_pid()` dereferencing a **wild `pid->numbers[].ns` pointer**, the `pid`
  otherwise intact — a localized stray-write into one field.
- **Cause 1 — multi-CPU corruption (#108, fixed by `patches/0004`).** The old
  `user_task_set_affinity()` `cpu_device_up()`'d a *fresh* CPU per concurrent
  user task even at `maxcpus=1`, so a few busy shells ran truly parallel and
  corrupted shared state. The patch pins every user task to the boot CPU →
  strictly single-CPU. Single shell + up to 6 busy terminals went clean; **8
  terminals in tight fork loops still panicked** (3/3 in the #118 re-repro).
- **Cause 2 — kernel stack overflow (#118, fixed by `patches/0005`).** The wasm
  arch gave each task a **one-page (4K) kernel shadow stack** (`THREAD_SIZE_ORDER
  0`; the `__stack_pointer` stack for address-taken locals) in plain linear
  memory with **no guard page**. Deep call chains under heavy concurrent
  reaping — `wait` → `release_task` → `free_pids` with signal delivery and
  poll/select frames stacked on — overrun 4K, and the overflow lands in
  whatever page the allocator placed *below* the stack, e.g. a `pid` slab page.
  The forensics matched exactly: the corrupted field is the **last field of a
  slab object adjacent to a stack page**, and the captured wild value
  (`0x31311940` vs good `0x00071940`) differs only in its top two bytes —
  **ASCII `"11"`**, decimal-digit text from a number-formatting buffer (PIDs run
  into the 1100s during the fork storm). That also explains why it stayed
  single-CPU, scaled with load, surfaced at multiple sites, and why a targeted
  `free_pid` guard couldn't contain it.

**Verification (`scripts/linux-demo/stress8.mjs` — 8 consoles × 120-iteration
fork loops, full-Chromium under xvfb):** baseline kernel panicked **3/3**; with
`patches/0005` (16K stacks) it survived **4/4** (plus 2/2 at 240 iterations),
with multitty/boot regressions green. `CONFIG_SCHED_STACK_END_CHECK` is now on
(pc.config + build.sh) so any future overflow BUGs loudly at the culprit task
in `schedule()` instead of silently corrupting a neighbour. Note for stress
runs: the Playwright **headless-shell** build crashes the whole tab under the
8-console fork storm — drive the **full Chromium** build headed under
`xvfb-run` (see CLAUDE.md's visual-regression notes).

> `TIOCSWINSZ` resize **landed** (`patches/0003-hvc-wasm-winsize.patch`): the hvc
> driver polls a host winsize call and `__hvc_resize`s the tty, so the guest
> tracks the window size — `scripts/linux-demo/resize.mjs` PASS.

### 2. Phase C — host-instantiated `exec` — ✅ done
`fs/binfmt_wasm.c` loads any position-independent wasm with a `dylink.0` MEMINFO
section (mmaps the file via `vm_mmap`, parses meminfo) and `wasm_load_executable()`
hands the bytes to the host, which `WebAssembly.instantiate()`s the module with
the syscall imports on the task's worker. The 9P server reports VFS files
executable (`0755` in `js/linux/ninep/server.js` `modeOf` — without it `MAY_EXEC`
rejects every VFS file, since chmod is a no-op), so `vm_mmap` over `trans_cb`
serves the program bytes and a program runs straight from `/mnt/pc`.

**Verified end-to-end with a non-BusyBox program** (`scripts/linux-demo/exec-prog.mjs`):
`cbhello` — built from `cbhello/cbhello.c` via the `wasm32-linux-musl`, `-fPIC
-shared` (→ `dylink.0`) recipe in `cbhello/build.sh` — is seeded into the VFS and
exec'd from `/mnt/pc/Home/cbhello`, printing its message and echoing argv (exit
0). The recipe emits a module with crt1.o's `_start` + the `__wasm_syscall_N` /
`memory` / table imports the host bridge wires (the same shape as `vendor/busybox`).
(`scripts/linux-demo/exec.mjs` separately exec's a copied busybox from ramfs + VFS.)

`cbhello/build.sh` is the **seed of Phase E's `stdenv`**: the reusable recipe that
turns C into a runnable guest program. Phase E generalizes it into a package
manager (deps, a store, substitution) — no further kernel/host work needed.

### 3. Phase E — the Nix ladder

**N2 feasibility gates — both open** (`scripts/linux-demo/threads.mjs` +
`cbthreads/`): **pthreads work end-to-end** (create/join/return values/shared
atomics) after the musl clone-varargs fix (`patches/musl/0001` — the wrapper
only extracted tls/ctid for `CLONE_CHILD_SETTID`, so pthread_create's
`CLONE_SETTLS|CLONE_CHILD_CLEARTID` got TP=0: `pthread_self()`=NULL made
`__pthread_exit`'s lone-thread check `exit(0)` the whole process, and the NULL
ctid meant joins never woke). **POSIX file locking works** on ramfs and the 9P
mount (`CONFIG_FILE_LOCKING=y` + server `Tlock`/`Tgetlock`; v9fs emulates
`flock` as a whole-file POSIX lock, so don't mix flock+fcntl on one 9P file).
The remaining N2 work is building nix's C++ closure for `wasm32-linux-musl` —
toolchain work, no known kernel/runtime walls. Note for that toolchain: user
programs must define `main(int, char**)` — a `main(void)` signature takes a
broken crt path (`__original_main`, no TLS init) and SIGILLs at startup.
N0 (exec a wasm program — ✅ done, Phase C above) → N1 (seeded `/nix/store` over
9P — ✅ done: multi-mount 9P by per-connection `cid` + a read-only content-addressed
store VFS, verified e2e by `exec-prog-nix.mjs`; the only follow-up is baking the
`/nix` mount into `pc-init` for a boot-time mount instead of the post-boot one the
test issues) → N2 (Nix in-guest,
offline) → N2.5 (substitute from a prebuilt, same-origin binary cache mirrored
into the VFS — the everyday install path) → N3 (in-guest source build) → N4
(optional open-web fetch). The hard novel piece is the build-time
`wasm32-linux-wasm` nixpkgs `stdenv` that *produces* the cache; users never run
the toolchain.

### Polish & smaller follow-ups
**Done** (all verified headless):
- [x] **Clipboard end-to-end** — `cat /mnt/pc/Ctl/clipboard` reads pc's clipboard
  and `echo > /Ctl/clipboard` sets it, both via the real `js/clipboard.js`
  `getClipboardText` mirror (`scripts/linux-demo/ctl-e2e.mjs`). The mirror reflects
  pc-side copies (`copyText` + selection), **not** arbitrary OS-clipboard content
  (browsers can't read it synchronously) — that bound is by design.
- [x] **Console reuse reset** — closing a window sends Ctrl-D to the freed console
  (inittab respawns a fresh getty→login→shell chain, re-registering the session
  in utmp) and drops its buffered output, so a recycled console starts clean
  (`kernel-service.js` `onKill` + `boot.js` `console().reset()`).
- [x] **Console cap** — past `HVC_CONSOLES` the app shows a clear alert instead of
  opening a dead window (`hasFreeConsole()` gate).
- [x] **Shut Down / survives-close test** — `scripts/linux-demo/survives-close.mjs`:
  close → kernel stays (tray) → relaunch resumes → Shut Down tears down.
- [x] **`/Ctl/open` path mapping** — strips a `/mnt/pc` prefix (so the in-guest path
  works) and notifies on a missing target instead of silently no-op'ing.

Deferred:
- [ ] **CI kernel-boot coverage** — the headless boot tests (`run` / `multitty` /
  `resize` / `writes` / `ctl-e2e` / `survives-close`) need a browser. With #108
  (`patches/0004`) and #118 (`patches/0005`) fixed, boots are reliable even
  under the 8-terminal stress (`stress8.mjs` — note it needs the full Chromium
  build under `xvfb-run`; the headless shell crashes under that load). Still
  manual for now.

### Housekeeping
- Track upstream `linux-wasm` `master`/`wasm-7.0`; the patches (`trans_cb`, hvc
  multi-console, hvc winsize, single-CPU pin, 16K stacks) are thin — upstreaming
  is plausible (their roadmap lists driver support; the 4K-stack overflow fix
  in `patches/0005` is a genuine upstream bug, root-caused in our #118 but per
  direction not filed upstream).
- The merged stack branches (`claude/linux-9p-1…7`) are stale and can be deleted.

## Known limitations (PoC)

- **No fork-without-exec** — NOMMU has no `vfork`/COW, so shell command
  *substitution* `$(cmd)`, subshells, and pipes-of-builtins fail with
  *"vfork() is not implemented yet, use clone() instead!"*. Direct fork+exec
  (`ls`, `cat`, `tty`, `uname`, external commands) works fine.
- ~~**Panic under synthetic extreme concurrency**~~ — **fixed** (#108 +
  #118): `patches/0004` (single-CPU) + `patches/0005` (16K kernel stacks; the
  residual was a 4K shadow-stack overflow corrupting the neighbouring slab
  page). 8 terminals in tight fork loops now survive (was 3/3 panic);
  `CONFIG_SCHED_STACK_END_CHECK` BUGs loudly if a deeper overflow ever shows
  up (see Remaining work §1).
- **Console reuse** — closing a Linux window frees its hvc console back to a
  pool; reopening may land on a console whose shell carries prior state (the
  shell isn't reset). Fine for a PoC; revisit if it bites.

## Known guest gaps

The guest is a real kernel + a patched musl/BusyBox userspace, not a complete
POSIX system. Gaps fall into three classes by **failure mode** (issue #137).
This is the one grep target for "why did the guest do something weird?" — keep
it current as the gaps below close.

Two detectors find these before a user does:
- **`scripts/linux-audit/syscall-arity.mjs`** — offline (sources only, no
  toolchain): cross-checks every musl `__syscall*(SYS_x, …)` call-site arity
  against the kernel's `SYSCALL_DEFINEk` arity. Catches the whole **panic**
  class statically. Run via `scripts/linux-audit/fetch-trees.sh` first.
- **`scripts/linux-demo/applet-sweep.mjs`** — one boot, runs every BusyBox
  applet in trivial form, asserting zero panics and logging ENOSYS / silent
  outliers. Catches what static analysis can't model (fallbacks, `/dev`
  expectations, applet wiring).

### Class 3 — wasm syscall-arity mismatch → **kernel panic** (most dangerous)

On wasm a syscall is a **typed indirect call** into the kernel's
`sys_call_table` (`arch/wasm/kernel/traps.c` `__wasm_syscall_N`). A musl call
site whose arg count ≠ the kernel's `SYSCALL_DEFINEk` arity is a
function-signature-mismatch trap **in kernel mode** → `"Aiee, killing interrupt
handler!"`. Fixed instance: musl's 3-arg `__setxid()` vs 1/2-arg `sys_set*id`
(`patches/musl/0003`). Caveat for triage: the clone/exec/exit *family* is
threaded through the host (not the plain typed table), so e.g. `fork`'s 2-arg
`SYS_clone` is **safe** despite a 5-arg `sys_clone` — confirm a static finding
with a real boot (`PROBE_CMDS=… bun scripts/linux-demo/probe.mjs`).

Audit findings against the 2026-06-11 artifacts — **all fixed by
`patches/musl/0004-misc-exact-syscall-arity.patch`** (initramfs rebuilt via
the `linux-wasm-userspace` workflow; verified: the awk repro appends
correctly, wall/writes/threads suites pass, and the full applet sweep — 397
applets, one boot — reports zero panics and zero ENOSYS outliers). Kept for
the record:

| Site | musl→kernel | Reach | Status |
|---|---|---|---|
| `fcntl@2` → `sys_fcntl64` (3) | 2 vs 3 | **stdio append mode** (`fopen "a"` / `__fdopen` `F_GETFL`/`F_SETFL`), `dup2(x,x)`, `fchmod`/`fchown`/`fchdir`, `posix_spawn` dup2 | was a **confirmed panic** — `awk 'BEGIN{print "x" >> "/tmp/a"}'` killed the kernel; fixed (padded to 3 args) + verified green |
| `openat@3` → `sys_openat` (4) | 3 vs 4 | `fchmodat` with `AT_SYMLINK_NOFOLLOW` only | fixed (BusyBox `chmod` takes the 3-arg `fchmodat` fast path, which already matched) |
| `ppoll@4` → `sys_ppoll` (5) | 4 vs 5 | `pause()` (no `SYS_pause` on wasm → `ppoll(0,0,0,0)`) | fixed |
| `exit@0` → `sys_exit` (1) | 0 vs 1 | **detached** pthread self-unmap (`__unmapself`; normal thread exit uses the 1-arg form) | fixed — was relevant to the Phase E threads work |
| `ptrace@5` → `sys_ptrace` (4) | 5 vs 4 | `ptrace()` callers (no BusyBox `strace`) | fixed (dropped the SPARC-only 5th arg) |

Cross-class (compiled out now, so `-ENOSYS` today — but a **latent panic** the
moment the `CONFIG` is enabled *without* also fixing the musl arity):

| Site | musl→kernel | Note |
|---|---|---|
| `membarrier@2` → `sys_membarrier` (3) | 2 vs 3 | `CONFIG_MEMBARRIER=n`. #137 flags membarrier for future language runtimes — enabling it needs the musl site padded too. |
| `fanotify_mark@6` → `sys_fanotify_mark` (5) | 6 vs 5 | `CONFIG_FANOTIFY` off. |

### Class 2 — compiled-out kernel features → **ENOSYS / dead applet**

Present-but-dead userspace from the tinyconfig-derived `pc.config`. Each is a
decision: enable in `pc.config` (kernel rebuild) or accept as unsupported —
never leave *undocumented* (an undocumented dead `syslogd -C` fork-stormed
BusyBox init in #136).

- `CONFIG_SYSVIPC=n` → `ipcs`/`ipcrm` dead; `syslogd -C` (handled — `pc-init`
  runs file-backed `syslogd`, no `-C`); POSIX `shm_open`/`sem_open` need
  `/dev/shm` (no SYSVIPC + no `CONFIG_TMPFS` → would have to be ramfs).
- `CONFIG_INOTIFY_USER=n` → `inotifyd` dead.
- `CONFIG_POSIX_MQUEUE=n`, `CONFIG_AIO=n`, `CONFIG_MEMBARRIER=n` (see Class 3
  cross-over), `CONFIG_KCMP=n`.
- `CONFIG_TMPFS` absent → no `/dev/shm`; POSIX shared memory unsupported.

### Class 1 — musl deliberate stubs → **silent no-op**

musl stubs whole APIs by design; calls "succeed" doing nothing.

- **utmp** — *fixed*: musl stubbed the whole API (`getutxent()`→NULL), making
  `wall`/`who`/`w`/`last` silent no-ops; `patches/musl/0002` gives a real
  file-backed utmpx (verified, `wall.mjs`).
- **`dlopen`/`dlsym`** — always fail in static binaries. Irrelevant to BusyBox;
  decide the story before the Phase E Nix work (which links `libdl`-shaped
  things) — tracked in #139.
- **`catopen`/`catgets`** — message catalogs unsupported (cosmetic).
- **`shm_open`/`sem_open`** — need the `/dev/shm` mount above (Class 2).

## Section map

The `docs/linux.md §N` references scattered through the code resolve to:

| Legacy § | Here |
|---|---|
| §9 / §9.2 / §9.3 | Architecture — the request path; JS 9P stack; the kernel patch |
| §10 | Desktop bridge (`/Ctl` control files) |
| §11 / §11.6 | Remaining work → Phase E (Nix ladder; prebuilt cache) |
| §13 / §13.1 | The app; Remaining work → app lifecycle |
| §16 | Status at a glance (phasing) |
| §16.1 | Testing (headless) |
| §19 | `protocol.js` (9P2000.L codec) |
