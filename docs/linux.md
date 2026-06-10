# Linux (terminal V2) — real linux-wasm kernel, VFS over 9P

> **Status doc — keep this current.** Living record of the V2 Linux effort
> (issue #74): the architecture as built, what's verified, and what remains.
> Update the **Status at a glance** table and **Remaining work** section whenever
> a phase moves. The original 3000-line design spec lived on an unmerged branch
> (`claude/practical-bardeen-ZKwl3`) and never landed; this as-built doc replaces
> it and is what the `docs/linux.md §N` references in the code now point at (see
> the **Section map** at the bottom).
>
> **Last updated:** 2026-06-10 · **landed:** the #74 V2 vertical slice
> (PRs #96–#103, on `main`) + the §13.1 singleton-service + tray + **multi-tty**
> (PR #105, in review) · **headless boot + multi-console verified** in Chromium.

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
| **A** | Boot Linux in a window | ✅ | Boots to `~ #` in a Terminal window via `LinuxSession`; reuses the V1 terminal app. §13.1 **singleton kernel service + tray + multi-tty** done (PR #105): one kernel, one hvc console per window, survives-close, New Terminal / Shut Down. Runs `maxcpus=1` to dodge an SMP race (see Remaining work). Only `TIOCSWINSZ` console resize remains. |
| **B** | Mount VFS over 9P | ✅ | `ls /mnt/pc` shows pc's real mount tree; a file written with `vfs.write` reads back inside Linux. Full codec→server→transport→ring→host-call + kernel `trans_cb`. (Reads verified end-to-end; writes implemented — see Remaining work.) |
| **C** | Host-instantiated `exec` (`cb_exec`) | ⬜ | Only the BusyBox applets baked into the initramfs run. Running an arbitrary program `.wasm` on a fresh worker is not built yet. Prereq for Nix. |
| **D** | Desktop control files (open/clipboard/notify) | 🟡 | The `/Ctl` device backend is built and tested *through the real 9P server*, **but not wired into the running app** — `boot.js` hands the server the plain `js/vfs`, and `pc-init` mounts only `/mnt/pc`, so `echo calc > /mnt/pc/Ctl/open` doesn't work in the live app yet. |
| **E** | Nix ladder (N0→N4) | ⬜ | Source-based package manager targeting wasm + a prebuilt binary cache mirrored into the VFS. Depends on C. The build-time `wasm32-linux-wasm` nixpkgs `stdenv` is the genuinely novel piece. |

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
| `server.js` | `createNinePServer({ vfs })` — one handler per message → a plain `vfs.*` call; inode→qid interning; honors `O_TRUNC` on `Tlopen`. No app-specific special-casing. |
| `mem-vfs.js` | In-memory implementation of the async typed-record VFS API, so the request path runs headless under `bun test`. |
| `ring.js` | The SAB ABI both sides pin: a doorbell + N request/reply slots; the client frees a slot only after reading its reply. |
| `transport.js` | The 9P-server loop. `serviceOnce()` drains slots and dispatches `server.handle()`; `run()` sleeps on the doorbell via `Atomics.waitAsync`. |
| `host-call.js` | `wasm_driver_9p_request` — the import the kernel calls. Copies the frame out of kernel memory, drives `ring.clientRequest` (blocking the task-worker), copies the reply back (grow-safe). |

### Desktop bridge — `js/vfs/backends/ctl-device.js`
A synthetic "device" VFS backend (Plan 9 control-file style): **read generates,
write acts.** `installDefaults(seams)` wires `open`/`clipboard`/`notify` from
injected desktop seams; `js/vfs/index.js` `readBlob()` delegates to
`backend.fs.readBlob(sub)` so device reads compute fresh. The 9P server stays a
pure bridge — side effects live in the node handler. **Built + server-tested; not
yet mounted in the live app (Phase D, see Remaining work).**

### Boot + session — `js/linux/`
| File | Role |
|---|---|
| `boot.js` | `bootLinux({ vfs, onData })` — compiles `vmlinux.wasm`, loads the initramfs, creates the ring, runs the 9P server on this thread, and spawns the kernel host with the ring wired in. Returns `{ write, onData (via opts), kill }`. |
| `session.js` | `openLinuxSession()` — adapts `boot.js`'s console to the V1 `TerminalSession` seam (`{ write, onData, resize, kill }`), wired to the real `js/vfs`. Buffers boot output until the renderer attaches so the boot log isn't lost. `resize()` is a no-op (TIOCSWINSZ TODO). |

### The app — `js/apps/linux/`
`manifest.js` registers **Linux** (`px-terminal`, category `tool`). `index.js` is
a thin launcher: `loadAppModule("terminal").openWith({ sessionFactory:
openLinuxSession, title: "Linux", app: "linux" })` — it reuses the Terminal app's
window + xterm renderer through a **published intent** (never a cross-app
import). The window is `app:"linux"`, so its lifecycle (and the kernel it carries)
belongs to the Linux app. `js/apps/terminal/index.js` grew the `openWith({
sessionFactory, title, app })` intent to make any `TerminalSession` backend
mountable.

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
- **`pc.config`** — `CONFIG_NET` / `NET_9P` / `NET_9P_CB` / `9P_FS`.
- **`pc-init`** — the initramfs `/init`: `mount -t 9p -o
  trans=cb,version=9p2000.L,msize=65536,aname=/ cb /mnt/pc`, then `exec /sbin/init`.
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
- **Multi-tty is verified headless** — `scripts/linux-demo/multitty.mjs` boots one
  kernel, opens three hvc consoles, and asserts each shell is independent (a
  distinct marker + `tty` per console shows only in its own console). PR #105's
  desktop screenshots show two Linux terminals (`/dev/hvc0` + `/dev/hvc1`) on one
  kernel. Concurrent fork/exec at `maxcpus=3` panics ~1/8 (the SMP `do_exit`
  race); `maxcpus=1` is panic-free (0/8+), so `boot.js` pins it.
- **The committed artifacts are real builds** — the single-console kernel
  (2026-06-09) and the **multi-console rebuild** (2026-06-10: 8 hvc lines +
  devtmpfs, PR #105). `build.sh` is idempotent and pins the kernel SHA.

## Remaining work

In rough dependency order.

### 1. `TIOCSWINSZ` resize + re-enable SMP (Phase A tail)
The §13.1 **singleton kernel service + tray + multi-tty** all landed (PR #105):
one kernel, one hvc console per window (`js/linux/kernel-service.js`), a tray icon
that survives window closes, and a New Terminal / Shut Down menu. The kernel
registers 8 hvc lines (`patches/0002-hvc-wasm-multi-console.patch`) and `pc-init`
respawns a shell on each via devtmpfs + inittab. Two follow-ups remain:
- **`TIOCSWINSZ` resize** — `session.js` `resize()` is a no-op; the hvc console is
  fixed-size. Plumb cols/rows to the kernel (a host winsize poll → `hvc_resize`,
  a `0003` hvc patch).
- **Re-enable SMP** — multi-tty runs `maxcpus=1` (`boot.js`) because concurrent
  fork/exec across CPUs intermittently trips a linux-wasm SMP bug (`do_exit` in
  interrupt context → "Aiee, killing interrupt handler!", ~1/8 at `maxcpus=3`).
  Single-CPU is panic-free; re-enabling SMP needs that kernel race fixed.

### 2. Finish Phase D — wire `/Ctl` into the live app
The backend exists; it just isn't mounted in the running session. Compose the
`ctl-device` backend into the `vfs` handed to `createNinePServer` in `boot.js`,
call `installDefaults(seams)` with the real desktop seams (`openApp`, clipboard,
notifier), and expose it at `/mnt/pc/Ctl` (or mount a second 9P tree). Then verify
`echo calc > /mnt/pc/Ctl/open`, `cat /mnt/pc/Ctl/clipboard`, and
`echo hi > /mnt/pc/Ctl/notify` from inside Linux. Browser-verify (the side
effects touch the desktop).

### 3. Verify/round out Phase B writes
Reads are verified end-to-end. The server implements the write path
(`Twrite`/`O_TRUNC`); confirm `echo … > /mnt/pc/Home/x` and `vi`-style rewrites
round-trip back to `vfs.write`, including truncation and append, against the real
IDB VFS.

### 4. Phase C — `cb_exec` (host-instantiated exec)
The kernel exec hook + JS host bridge that `new WebAssembly.Instance(...)`s a
program `.wasm` on a fresh worker importing the kernel's shared memory + syscall
table (a *new* module, not modified code — wasm-legal). Unlocks running programs
beyond the baked-in BusyBox image. Substantial kernel + host work; prereq for Nix.

### 5. Phase E — the Nix ladder
N0 (exec a wasm program) → N1 (seeded `/nix/store` over 9P) → N2 (Nix in-guest,
offline) → N2.5 (substitute from a prebuilt, same-origin binary cache mirrored
into the VFS — the everyday install path) → N3 (in-guest source build) → N4
(optional open-web fetch). The hard novel piece is the build-time
`wasm32-linux-wasm` nixpkgs `stdenv` that *produces* the cache; users never run
the toolchain.

### Housekeeping
- Track upstream `linux-wasm` `master`/`wasm-7.0`; `trans_cb` is a thin patch,
  not a hard fork — upstreaming it is plausible (their roadmap lists driver
  support).
- The merged stack branches (`claude/linux-9p-1…7`) are stale and can be deleted.

## Known limitations (PoC)

- **No fork-without-exec** — NOMMU has no `vfork`/COW, so shell command
  *substitution* `$(cmd)`, subshells, and pipes-of-builtins fail with
  *"vfork() is not implemented yet, use clone() instead!"*. Direct fork+exec
  (`ls`, `cat`, `tty`, `uname`, external commands) works fine.
- **Single CPU** — multi-tty pins `maxcpus=1` (Remaining work §1) to dodge the
  SMP `do_exit` race; no task parallelism.
- **Console reuse** — closing a Linux window frees its hvc console back to a
  pool; reopening may land on a console whose shell carries prior state (the
  shell isn't reset). Fine for a PoC; revisit if it bites.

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
