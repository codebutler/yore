# Linux (terminal V2) — real linux-wasm kernel, VFS over 9P

> **Status doc — keep this current.** Living record of the V2 Linux effort
> (issue #74): the architecture as built, what's verified, and what remains.
> Update the **Status at a glance** table and **Remaining work** section whenever
> a phase moves. The original 3000-line design spec lived on an unmerged branch
> (`claude/practical-bardeen-ZKwl3`) and never landed; this as-built doc replaces
> it and is what the `docs/linux.md §N` references in the code now point at (see
> the **Section map** at the bottom).
>
> **Last updated:** 2026-06-11 (+ build/test-cycle speedups #129) · **landed:** the #74 V2 vertical slice
> (PRs #96–#103, on `main`) + the §13.1 app — multi-tty + /Ctl desktop control
> (#105) + **TIOCSWINSZ** resize (stacked) + the **#108 fix for realistic use**
> (kernel `patches/0004` forces single-CPU; an extreme-concurrency residual stays
> tracked in #118) + **Phase C done** (a non-BusyBox program, built from C via the
> `wasm32-linux-musl` recipe, runs from the 9P VFS) + **Phase E/N1 done** —
> multi-mount 9P (per-connection `cid` from `trans_cb` through the ring to a
> per-connection server) + a read-only content-addressed `/nix` store; a program
> runs from `/nix/store` over 9P (concurrent with `/mnt/pc`), verified headless
> (`exec-prog-nix.mjs`) + **N2 gates open** — pthreads work (musl clone-varargs
> fix) and POSIX file locking works on ramfs + 9P (`CONFIG_FILE_LOCKING` +
> server `Tlock`/`Tgetlock`), `threads.mjs` + **utmp session accounting**
> (getty→login per console + musl patched with file-backed utmpx, so
> `wall`/`who`/`w` work across the multi-tty consoles — `wall.mjs`) ·
> **verified headless** in Chromium + **the substituter machinery (JS) landed**
> — NAR codec + `.narinfo` parse + real-nixbase32 NAR-hash verification + closure
> walk (`nar.js` / `nix-substitute.js` / `nix-base32.js`); a program runs from a
> `/nix/store` path **substituted from a binary cache** (in-memory), verified
> headless (`substitute.mjs`) + **xz decompression wired** — pluggable
> decompressors (`nix-decompress.js`, vendored liblzma-wasm
> `vendor/xz-decompress/`) + dual-end integrity (`FileHash` over the `.xz`,
> `NarHash` over the NAR); a program runs from an **`xz`-compressed** `/nix/store`
> path decompressed in-browser — the real binary-cache wire format — verified
> headless (`substitute-xz.mjs`) + **`Sig:` Ed25519 trust** — `nix-signature.js`
> verifies a narinfo signature over Nix's exact fingerprint against pinned
> `trustedKeys` (WebCrypto, no vendoring); the `substitute-xz` e2e now signs
> cbhello's path and the substituter verifies it before trusting it (full
> signed→xz→verify→run) + **real binary cache over HTTP** — a producer
> (`nixcache/produce.mjs`) emits a signed/xz cache.nixos.org-layout cache on disk,
> an HTTP fetch client (`nix-cache-http.js`) installs from it, and a program
> installs from a real served cache (fetch→verify Sig→decompress→hash-check→run) —
> verified headless (`substitute-http.mjs`). The substituter consumer is
> functionally complete.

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
| **A** | Boot Linux in a window | ✅ | Boots to `~ #` in a Terminal window via `LinuxSession`; reuses the V1 terminal app. §13.1 **singleton kernel service + tray + multi-tty** + **TIOCSWINSZ** resize done: one kernel, one hvc console per window, survives-close, New Terminal / Shut Down, and the guest tty tracks the window size. Each console boots a **getty → login (autologin root) chain that records the session in `/var/run/utmp`** (musl patched with a file-backed utmpx — `patches/musl/`), so `wall` broadcasts across terminals and `who`/`w`/`users`/`last` report real sessions (`wall.mjs`). Runs strictly single-CPU (`maxcpus=1` + kernel `patches/0004` pins user tasks to the boot CPU), which **fixes the #108 panic for realistic use** (single shell + up to 6 busy terminals clean); a deep concurrent-reap race remains only under synthetic extreme load (8 terminals all in tight loops), tracked in #118. |
| **B** | Mount VFS over 9P | ✅ | `ls /mnt/pc` shows pc's real mount tree; reads + **writes** verified end-to-end — `echo … > /mnt/pc/Home/x` (create), `>` (O_TRUNC overwrite), and `>>` (append) all round-trip to the real IndexedDB VFS (`scripts/linux-demo/writes.mjs`). Full codec→server→transport→ring→host-call + kernel `trans_cb`. |
| **C** | Host-instantiated `exec` (`cb_exec`) | ✅ | Done. `fs/binfmt_wasm.c` + the host bridge instantiate *any* PIC-wasm (dylink.0); the 9P server reports VFS files executable. Verified **end-to-end with a non-BusyBox program** — `cbhello`, built from C via the `wasm32-linux-musl` recipe (`scripts/linux-demo/cbhello/build.sh`) and exec'd from the 9P VFS (`exec-prog.mjs`). The reusable build recipe seeds Phase E's stdenv. |
| **D** | Desktop control files (open/clipboard/notify) | ✅ | Wired into the live app (PR #105): the Linux app injects desktop seams and `boot.js` mounts `/Ctl` over 9P (`js/linux/ctl-mount.js`). `echo calc > /mnt/pc/Ctl/open` launches a pc app, `cat /mnt/pc/Ctl/clipboard` reads pc's clipboard, `echo … > /mnt/pc/Ctl/notify` posts a toast (`js/notify.js`). |
| **E** | Nix ladder (N0→N4) | 🟡 | **N0 ✅ N1 ✅** — a read-only content-addressed `/nix` store mounts beside `/mnt/pc` (multi-mount 9P by per-connection `cid`) and a program runs from its store path (`exec-prog-nix.mjs`). **N2 gates ✅** (`threads.mjs`): pthreads (musl clone-varargs fix) + POSIX file locking on ramfs/9P (`CONFIG_FILE_LOCKING` + `Tlock`). **N2.5 substituter consumer ✅** — the full Nix install path in JS: NAR codec + `.narinfo` + nixbase32 + xz (vendored liblzma-wasm) + dual-end hashing + `Sig:` Ed25519 trust + a real on-disk signed cache fetched over HTTP (`nix-{substitute,base32,decompress,signature,cache-http}.js`, producer `nixcache/produce.mjs`; e2e `substitute*.mjs`). **Frontier:** *producing* runnable `wasm32-linux-musl` packages — the build-time `stdenv` (host) + an in-guest toolchain (`clang`/`wasm-ld` to wasm, needs `libc++` for the target) so the guest can build source it doesn't have cached. |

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
| `nix-store.js` | `createNixStore(packages)` — a read-only, content-addressed store VFS for `/nix` (Phase E/N1). Hashes each package's contents (SHA-256 → Nix base32) into a `<hash>-<name>-<ver>` store-path dir; mutations reject EROFS. Built on an in-memory `MemVfs` tree. Registered as `boot.js`'s `nix` 9P export (`opts.nixStore`) and **verified e2e** (`scripts/linux-demo/exec-prog-nix.mjs`: mount at `/nix`, run `cbhello` from its store path, concurrent with `/mnt/pc`). `createNixStoreFromPaths(entries)` is the substituter seam — same read-only store, but places files at a *given* store path (the cache's narinfo is authoritative; no content-hash recompute). The `pc-init` boot-time `/nix` mount is the remaining polish; OPFS persistence is an N2.5 concern, once substitution writes store paths. |
| `nar.js` | The Nix Archive (NAR) codec — `encodeNar`/`decodeNar` (the canonical reproducible file-tree serialization a binary cache ships) + `filesToNode`/`nodeToFiles` (flat `{path:bytes}` ↔ node tree). Pure, dependency-light (`bun test`). |
| `nix-substitute.js` | The minimal **substituter** (Phase E/N2): `substitutePath`/`substituteClosure` fetch a `.narinfo` + (possibly compressed) NAR from a binary-cache abstraction, verify **three legs of trust** — `Sig:` (a pinned trusted key vouched for the narinfo, opt-in via `opts.trustedKeys`), `FileHash`/`FileSize` over the download, then `NarHash`/`NarSize` over the decompressed NAR — decode, and walk `References:` for the whole closure → entries for `createNixStoreFromPaths`. **Compression is pluggable** (`opts.decompressors`): `none` built in, `xz` injected from `nix-decompress.js`. Pure leaf (no wasm imported here). In-memory cache today; a real remote fetch is the scoped-out follow-up. Verified e2e (`scripts/linux-demo/substitute.mjs` none, `substitute-xz.mjs` signed+xz). |
| `nix-decompress.js` | Concrete NAR decompressors for the substituter — `xzDecompress` + a `decompressors` table (`none`, `xz`), wrapping the vendored liblzma-wasm (`vendor/xz-decompress/`). Kept out of `nix-substitute.js` so that stays a pure leaf; this one imports the wasm. Headless-testable (the wasm runs under `bun test` against a committed `xz -9` fixture). |
| `nix-signature.js` | narinfo `Sig:` verification — `fingerprint()` (Nix's exact signed string: `1;<storePath>;<narHash>;<narSize>;<full-ref-paths>`) + `verifyNarInfoSig(info, trustedKeys)` (Ed25519 via WebCrypto, like identity.js; true iff a signature verifies under a pinned trusted key). Exports `CACHE_NIXOS_ORG_KEY`. Pure, no vendoring; the third trust leg alongside FileHash/NarHash. |
| `nix-cache-http.js` | `httpBinaryCache(baseUrl)` — the REAL substituter cache (vs the unit tests' in-memory one): `narInfo(hash)` fetches `<hash>.narinfo` (404 → null), `fetchNar(url)` fetches the `nar/<filehash>.nar.xz`, both over HTTP from a served cache directory. `fetch` is injectable for tests. The producer side is `scripts/linux-demo/nixcache/produce.mjs` (a node tool that emits the signed/xz cache); the loop is verified e2e by `substitute-http.mjs`. |
| `nix-base32.js` | The *real* Nix base32 hash codec (`nixBase32Encode`/`Decode`) — byte-compatible with `nix-hash`/`.narinfo`, used for NAR-hash verification. (Distinct from `nix-store.js`'s self-seed scheme.) Pure. |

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

### `make_task_dead` "Aiee" panic (#108) — fixed for realistic use; residual tracked
The kernel used to panic with **"Aiee, killing interrupt handler!"** during busy
sessions. The real story (the old "`do_exit` in interrupt, independent of CPU
count" framing was wrong):

- **It's not a scheduling/IRQ-accounting bug.** The panic is `make_task_dead()`
  (the oops/die path, *not* `do_exit()`) hitting its `in_interrupt()` guard,
  because a **kernel-mode wasm trap** is reported through `arch/wasm`'s
  `do_exception()` → `irqentry_nmi_enter()` (NMI context) → `make_task_dead()`.
- **The trap is a memory-OOB while reaping an exited child:** `free_pid()` reads
  a **wild `pid->numbers[].ns` pointer** (`__ns_ref_active_put` faults on it).
  The `pid` is otherwise intact (refcount/level/nr sane) — a localized stray-write
  into one field. So it's **pid-struct corruption during concurrent reaping**, in
  Linux 7.0's bleeding-edge pid/namespace teardown.
- **It scales with concurrent reaping, not `maxcpus`.** The old
  `user_task_set_affinity()` `cpu_device_up()`'d a *fresh* CPU per concurrent user
  task, so even `maxcpus=1` fanned out to many real-parallel CPUs under a few busy
  shells. Reproduced at `maxcpus=1` with 6 concurrent `ls` loops; **never** with a
  single shell (3000-iter churn is clean) — which is why the single-terminal
  default looked safe and #108 was mis-filed as CPU-independent.

**Fix — `patches/0004-wasm-pin-user-tasks-single-cpu.patch`:** pin every user task
to the boot CPU and drop the on-demand `cpu_device_up()`, so the guest runs
strictly on CPU0 (the well-exercised pre-SMP cooperative mode), removing the
multi-CPU parallelism that drove the corruption. Verified: only CPU0 ever onlines
(`nproc`=1) even under load; **single shell and up to 6 concurrently-busy
terminals are now clean** (k=6 was ~1/2 panic → 0/4 after), and
multitty / survives-close / 9P read all pass. A terminal needs no SMP parallelism.

**Residual (tracked in #118):** the *synthetic extreme* of **8 terminals all
running tight fork loops at once** still trips a broader form of the corruption
(it surfaces at multiple sites, single-CPU — a targeted `free_pid` guard does
*not* contain it: 4/5 still panicked). That's a deep concurrent-reap race in the
upstream kernel; pc keeps it as a known limitation rather than carrying a
corruption-masking band-aid. Far outside realistic terminal use.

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
**The substituter machinery (JS-side) is in** (`nar.js` / `nix-substitute.js` /
`nix-base32.js`, `scripts/linux-demo/substitute.mjs`). "Substitute" is how Nix
*installs without building*: fetch a pre-built store path from a binary cache.
We implement that path end to end at the JS layer — the **NAR codec** (Nix's
reproducible archive format), `.narinfo` parsing, **NAR-hash integrity
verification** (real nixbase32 over SHA-256 — the check that makes an untrusted
cache safe), and a `References:` **closure walk** — then lay the result into the
store via `createNixStoreFromPaths`. Verified e2e: cbhello is packaged as a NAR,
published into an in-memory cache, *substituted*, mounted at `/nix`, and run from
its content-addressed path. **`xz` decompression is now wired** (`nix-decompress.js`
+ vendored liblzma-wasm `vendor/xz-decompress/`): the substituter takes pluggable
`decompressors`, verifies **both** the download (`FileHash`/`FileSize`) and the
decompressed NAR (`NarHash`/`NarSize`), and `substitute-xz.mjs` runs cbhello from
an actual `nar.xz` — the real binary-cache wire format — decompressed in-browser.
**`Sig:` Ed25519 verification is now wired too** (`nix-signature.js`): the
substituter takes pinned `trustedKeys` and verifies a narinfo signature over
Nix's exact fingerprint before trusting a path — so the trust model is complete
(signature + download hash + content hash), exactly Nix's `trusted-public-keys`.
The `substitute-xz` e2e signs cbhello's path and verifies it in-browser. **And
the cache is now real, not in-memory**: a producer (`scripts/linux-demo/nixcache/
produce.mjs`) emits a signed/xz cache.nixos.org-layout cache on disk, and
`nix-cache-http.js` (`httpBinaryCache`) installs from it over HTTP —
`substitute-http.mjs` produces a cache, serves it, and a program installs from it
end to end (fetch→verify Sig→decompress→hash-check→mount→run). The substituter
**consumer is functionally complete**. Still scoped out (explicit boundaries, not
silent gaps): `bzip2`/`zstd` (one more entry in the decompressor map). This is the
transport for the N2.5 rung; it does
**not** put Nix itself in the guest (that's N2).

The remaining N2 work is building nix's C++ closure for `wasm32-linux-musl` —
toolchain work, no known kernel/runtime walls. Note for that toolchain: user
programs must define `main(int, char**)` — a `main(void)` signature takes a
broken crt path (`__original_main`, no TLS init) and SIGILLs at startup.
N0 (exec a wasm program — ✅ done, Phase C above) → N1 (seeded `/nix/store` over
9P — ✅ done: multi-mount 9P by per-connection `cid` + a read-only content-addressed
store VFS, verified e2e by `exec-prog-nix.mjs`; the only follow-up is baking the
`/nix` mount into `pc-init` for a boot-time mount instead of the post-boot one the
test issues) → N2 (Nix in-guest,
offline) → N2.5 (substitute from a prebuilt binary cache — the everyday install
path; **the substituter consumer is functionally complete in JS — NAR + narinfo,
`xz`, dual-end hashing, `Sig:` trust, AND a real on-disk cache fetched over HTTP**
(`nix-cache-http.js` + `nixcache/produce.mjs`, e2e `substitute-http.mjs`); what's
left is mirroring a cache into the VFS for offline use) → N3 (in-guest source
build) → N4 (optional open-web fetch).

**The frontier now is producing runnable wasm32 packages** — two halves: (a) the
build-time `wasm32-linux-musl` `stdenv` that compiles source to wasm (the host
side; `cbhello/build.sh` is its seed), and (b) an **in-guest toolchain** so the
guest can build source it doesn't have cached. (b)'s minimum is a self-hosting C
toolchain in the guest — `clang` + `wasm-ld` cross-built to `wasm32-linux-musl`
(needs `libc++` for the target first, not yet in the lw pipeline) + the musl
sysroot exposed in-guest + a `cc` wrapper (the `cbhello/build.sh` flags). No tiny
wasm-emitting compiler exists (tcc/chibicc emit native), so LLVM is the only
realistic backend — the open feasibility question (an "N3 gate", like the threads
gate) is whether a ~100 MB `clang.wasm` runs in-guest under NOMMU. Users never run
the toolchain in the cached path; it's the fallback for anything not cached.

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
  `resize` / `writes` / `ctl-e2e` / `survives-close`) need a browser. With the
  #108 fix (`patches/0004`) realistic-load boots are now reliable, so these are
  CI-viable; the only flaky case left is the synthetic 8-terminals-hammering
  extreme (#108 residual), which CI shouldn't run. Still manual for now.

### Housekeeping
- Track upstream `linux-wasm` `master`/`wasm-7.0`; the patches (`trans_cb`, hvc
  multi-console, hvc winsize, single-CPU pin) are thin — upstreaming the first
  three is plausible (their roadmap lists driver support). The residual
  concurrent-reap pid corruption (after #108's fix) is tracked in **our** issue
  #118, not filed upstream.
- The merged stack branches (`claude/linux-9p-1…7`) are stale and can be deleted.

## Known limitations (PoC)

- **No fork-without-exec** — NOMMU has no `vfork`/COW, so shell command
  *substitution* `$(cmd)`, subshells, and pipes-of-builtins fail with
  *"vfork() is not implemented yet, use clone() instead!"*. Direct fork+exec
  (`ls`, `cat`, `tty`, `uname`, external commands) works fine.
- **Panic only under synthetic extreme concurrency** — fixed for realistic use
  (`patches/0004` forces single-CPU; single shell + up to 6 busy terminals are
  clean). A residual concurrent-reap pid-corruption race (surfaces as the
  `make_task_dead` "Aiee" panic) still trips when ~8 terminals all run tight fork
  loops simultaneously; reload recovers. Deep upstream kernel bug, tracked in #118
  (see Remaining work §1).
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
