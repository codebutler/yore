# vendor/linux-wasm

A real Linux kernel compiled to WebAssembly (architecture port, not emulation),
plus a BusyBox/musl userspace, for pc's **Linux** app (ticket #74, V2 — see
`docs/linux.md`). pc loads two committed artifacts:

| File | What | Size |
|---|---|---|
| `vmlinux.wasm` | the kernel (Linux 7.0 wasm arch port) **with our `trans_cb` 9P transport built in** | 5.7 MB |
| `initramfs.cpio.gz` | BusyBox 1.36.1 + musl 1.2.5 userspace + `pc-init` | 660 KB |

These run as-is; `build.sh` only regenerates them.

## Provenance — pinned to the exact commits the committed artifacts were built from

| Component | Upstream | Ref | Commit |
|---|---|---|---|
| Build harness | https://github.com/joelseverin/linux-wasm | `master` | `3103d5c877a8f6251b4b451c866a46941fd1fab3` |
| LLVM (patched: GNU-ld linker scripts in `wasm-ld`) | https://github.com/joelseverin/llvm | `wasm-18.1.2` | `30dfc8fca8c206fa4f483e300937637291f61716` |
| Kernel | https://github.com/joelseverin/linux | `wasm-7.0` | `039e5f3e583f56f329657d1fe9945510dba10f41` |
| musl | https://git.musl-libc.org/git/musl | `v1.2.5` | `7fd8de89cfb515c53a554e628a34cd6e6fb108db` |
| BusyBox | **https://github.com/mirror/busybox** | `1_36_1` | `f236fb29a022bb0e5485eac132d5611cad474016` |

> BusyBox is taken from the **GitHub mirror**, not `git.busybox.net` — that
> host's TLS cert is expired (`CERTIFICATE_VERIFY_FAILED` / 503), which breaks
> upstream `linux-wasm.sh`'s busybox clone. `build.sh` replicates the upstream
> fetch (clone + the same `git am` patch) against the mirror.

Upstream is dual-author work (Joel Severin's port rebased on 7.0, with parts
from Tom Bell's https://github.com/tombl/linux). GPL-2.0; `LICENSE` is the
kernel's COPYING.

## What pc adds (in `patches/` + `pc.config` + `pc-init`)

The design (`docs/linux.md` §9) mounts pc's VFS into Linux over **9P**. The
kernel reuses its in-tree `v9fs` client; we add only the transport:

- **`patches/0001-9p-trans_cb.patch`** — `net/9p/trans_cb.c`, a `p9_trans_module`
  named `cb` whose `.request()` calls one Wasm host import,
  `wasm_driver_9p_request(cid, tc, tc_size, rc, rc_cap)` (plus its `Kconfig`/`Makefile`
  wiring, `CONFIG_NET_9P_CB`). Each mount is its own `p9_client`; `.create()` tags it
  with a unique connection id (`cid`, held in the transport-private `client->trans`)
  passed on every request, so several mounts sharing the one ring get isolated
  per-connection 9P state on the JS side (Phase E/N1 — `/mnt/pc` + `/nix`). The
  blocking + the real 9P work happen on the JS side — exactly like the in-tree
  console driver `drivers/tty/hvc/hvc_wasm.c` (`wasm_driver_hvc_get`). The JS half
  lives in `js/linux/ninep/`: `host-call.js` (the import → `ring.clientRequest`),
  `transport.js` + `ring.js` (the SAB ring — request slots carry the `cid` — + the
  9P-server worker loop), `server.js` (9P2000.L ↔ `vfs.*`, keyed per-connection so
  fid spaces don't collide across mounts).
- **`patches/0002-hvc-wasm-multi-console.patch`** — multi-tty (§13.1): forwards
  the hvc framework's `vtermno` to the `wasm_driver_hvc_put/get` host imports and
  `hvc_alloc`s `HVC_WASM_NR_CONSOLES` (8) lines, so several terminals share one
  kernel — one `/dev/hvcN` per window. hvc0 stays the boot console.
- **`patches/0003-hvc-wasm-winsize.patch`** — TIOCSWINSZ: the hvc driver polls a
  `wasm_driver_hvc_winsize(vtermno)` host import and `__hvc_resize`s the tty, so
  the guest tracks each terminal window's size (`set_winsize` in the runtime
  writes a per-console winsize SAB).
- **`patches/0004-wasm-pin-user-tasks-single-cpu.patch`** — fixes the #108 panic
  for realistic use. `arch/wasm`'s `user_task_set_affinity()` used to spread each
  user task onto its own CPU, `cpu_device_up()`ing a fresh one on demand — so even
  `maxcpus=1` fanned out to many real-parallel CPUs under a few busy shells, and
  the resulting concurrent child-reaping corrupted a `pid` struct (wild
  `numbers[].ns`) → in-kernel fault → `irqentry_nmi_enter()`+`make_task_dead()` →
  "Aiee, killing interrupt handler!" panic. This patch pins every user task to the
  boot CPU and drops the hot-plug, so the guest runs strictly single-CPU (the
  well-exercised cooperative mode). A terminal needs no SMP parallelism. (The
  residual single-CPU panic under synthetic extreme load turned out to be a
  stack overflow — see `patches/0005`.)
- **`patches/0005-wasm-enlarge-kernel-stack.patch`** — fixes the #118 residual
  panic (the rest of #108). The wasm arch gives each task a **one-page (4K)
  kernel shadow stack** (`THREAD_SIZE_ORDER 0` — the `__stack_pointer` stack
  holding address-taken locals) in plain linear memory with **no guard page**.
  Deep kernel paths under heavy concurrent child-reaping (wait/release_task/
  free_pid + signal delivery + poll frames) overrun 4K, and the overflow
  silently corrupts whatever page precedes the stack — captured as a wild
  `pid->numbers[].ns` whose top bytes were ASCII digits from a number-
  formatting buffer; the later dereference faults and surfaces via the wasm
  NMI path as "Aiee, killing interrupt handler!". The patch bumps
  `THREAD_SIZE_ORDER` to 2 (16K stacks, like other 32-bit ports' 8–16K).
  Verified with the repro (`scripts/linux-demo/stress8.mjs`, 8 consoles ×
  120-iteration fork loops): 4K-stack kernel panics 3/3; 16K kernel survives
  4/4 (plus 2/2 at 240 iterations).
- **`patches/0006-wasm-force-max-order.patch`** (#139 Gate 0.2) — adds the
  standard `ARCH_FORCE_MAX_ORDER` Kconfig knob to `arch/wasm` (mmzone.h
  already honors it; the arch just never exposed it). On NOMMU, exec
  (`binfmt_wasm` → `do_mmap_private`) needs the WHOLE program binary in one
  contiguous buddy allocation, so the default order 10 (4MB) is a hard cap on
  executable size — a real compiler binary (clang.wasm, ~10s of MB) could
  never load ("nommu: Allocation of length … failed"). The patch keeps the
  kernel default (10); pc's build sets order 15 (128MB blocks) via
  `configure_kernel`.
- **`patches/0007-wasm-binfmt-no-brk-slack.patch`** (#139 Gate 0.2) —
  `binfmt_wasm` used ONE mapping as both the brk area and the process stack
  (`end_brk = start_brk + stack_size = start_stack`), so brk(2) "succeeded"
  by handing out the live stack. musl mallocng allocates its metadata pages
  via brk → allocation-heavy programs (clang's static init; cbcpp's
  50k-malloc stress) corrupted stack and heap into each other (integrity
  aborts, garbage allocator state, std::bad_alloc); BusyBox survived on a
  single meta page. brk now gets zero slack (`end_brk = start_brk`) — a
  clean brk failure flips mallocng to its supported NOMMU mmap fallback.
- **`patches/0008-wasm-nommu-mprotect-return-success.patch`** (#139 Gate 0.2)
  — a strong `sys_mprotect` returning 0 on NOMMU (overriding the
  `COND_SYSCALL(mprotect)` weak stub). Correct POSIX behaviour on NOMMU, and
  mallocng's `alloc_meta` does call `mprotect(PROT_READ|PROT_WRITE)` on its
  metadata pages — without this it got `-ENOSYS`.
- **`patches/0009-wasm-trap-force-fatal-sig.patch`** (#139 Gate 0.2) — a Wasm
  trap (call_indirect signature mismatch, memory OOB, unreachable) has already
  unwound the faulting program on the host side before `raise_exception()` runs,
  so there is no instruction to resume and no way to run a user signal handler
  and return to the fault. `do_exception()` delivered the trap as a *catchable*
  `SIGILL`; if the task had a handler installed (LLVM/clang install crash
  handlers), the kernel tried to build a signal frame on `raise_exception()`'s
  synthetic stack pointer — not the trapped task's — and faulted out of bounds
  in `setup_rt_frame`/`signal_setup_done`, killing the *kernel* (surfaced when
  clang aborts during exit-cleanup: it prints `clang version 18.1.2` then the
  guest dies). `do_exception()` now calls `force_fatal_sig(SIGILL)` so a Wasm
  trap is unconditionally fatal (the only correct outcome — the program can't
  resume), terminating just the task and leaving the kernel/shell alive. Matters
  for the Nix ladder, where build processes trap/abort routinely.
- **`patches/0010-wasm-enlarge-user-stack.patch`** (#139 Gate 0.2) — bumps
  `WASM_STACK_SIZE` from `2*PAGE_SIZE` (8K) to 1 MiB. On NOMMU the user C stack
  is a single up-front mmap with no guard page or growth; 8K was overrun by
  LLVM's deeply-recursive init/parsing, silently corrupting the adjacent heap.
  The corruption only surfaced at `clang` exit cleanup (`llvm_shutdown` →
  `cl::Option` `StringMap` dtor → `free`) as a mallocng integrity abort, or as
  a corrupted-function-pointer "signature mismatch" — layout-sensitive, i.e.
  memory corruption, not a static ABI bug. cbcpp/BusyBox survived only because
  their call depth stays well under 8K. (8 MiB was tried first but fragmented away the big contiguous block the ~57 MB binary mmap needs.)
- **`patches/0011-wasm-exec-module-cache.patch`** (#139, tasks #11+#12) — the
  fix for the in-browser-build OOM. `binfmt_wasm` no longer `vm_mmap`s the whole
  (up to ~57 MB) user binary into guest memory — on NOMMU that is one contiguous
  buddy allocation, and a real `make` keeps several big binaries (make + sh +
  clang-driver + clang-`cc1`) resident at once, fragmenting the heap until exec
  can't find a free block (`Unable to mmap process binary, errno: -12`). Instead
  it reads just the head to parse the dylink.0 meminfo, then **streams the file
  to the host's compiled-Module cache** (`runtime/kernel-host.js`): the host
  compiles each binary once, keyed by an opaque per-inode `key`, and hands the
  cached `WebAssembly.Module` to exec reloads (same worker) and `clone()`'d task
  workers (via init) instead of a shared-memory byte range. New host imports:
  `wasm_exec_cached`/`wasm_exec_chunk`/`wasm_exec_compile`; `mm->start_code` now
  carries the cache key, not an address. This removes the OOM **and** the
  per-exec recompile, **without** carving the guest heap (the reverted exec
  arena's fatal flaw — it starved Nix's ~171 MB contiguous alloc). Full design +
  as-built: `docs/linux-exec-module-cache.md`. Replaces the streaming idea
  sketched under `patches/0007`. Verified locally (`smoke.mjs`, `exec-cc.mjs`,
  the `_make.mjs` OOM repro); CI rebuild pending (Actions down).
- **`pc.config`** — enables `CONFIG_NET` / `NET_9P` / `NET_9P_CB` / `9P_FS`, plus
  `CONFIG_DEVTMPFS` / `DEVTMPFS_MOUNT` so `/dev/hvc0..7` exist for the per-console
  shells, plus `CONFIG_FILE_LOCKING` (flock/fcntl — sqlite et al; off in the base
  tinyconfig), plus `CONFIG_SCHED_STACK_END_CHECK` (#118 — any future stack
  overflow BUGs loudly at the culprit in `schedule()` instead of silently
  corrupting a neighbouring page; one canary compare per context switch),
  plus `CONFIG_ARCH_FORCE_MAX_ORDER=15` (#139 Gate 0.2 — 128MB buddy blocks
  so NOMMU exec can load big binaries; knob from `patches/0006`).
  (`build.sh` applies these via `scripts/config`; `pc.config` mirrors them
  for reference.)
- **`patches/musl/0001-clone-varargs-tls-ctid.patch`** — fixes musl's
  `clone()`/`__clone()` wrappers (the linux-wasm musl patch added them because
  wasm can't call variadic asm): the variadic tail `(parent_tid, tls, child_tid)`
  was only consumed under `CLONE_CHILD_SETTID`, so pthread_create's flag set
  (`CLONE_SETTLS|CLONE_CHILD_CLEARTID`) silently dropped tls+ctid — every
  pthread ran with TP=0 (its exit `exit(0)`'d the whole process via
  `__pthread_exit`'s lone-thread check) and joins never woke (NULL ctid = no
  CLEARTID futex wake). Now consumed positionally, gated on the flags that
  reference each position. Applied idempotently by `build.sh` after
  `fetch-musl`; rebuilding musl rebuilds the sysroot `libc.a` AND BusyBox/the
  initramfs.
- **`patches/musl/0002-utmp-file-backed.patch`** — a real, file-backed
  utmp/utmpx for musl. Upstream musl *deliberately* stubs the whole utmp API
  (every `getutxent()` returns NULL; `_PATH_UTMP` is `/dev/null/utmp`), which
  made BusyBox `wall`/`who`/`w`/`users`/`last` silent no-ops in the guest. The
  patch reimplements `src/legacy/utmpx.c` with the classic glibc
  `login/utmp_file.c` semantics over `/var/run/utmp` — sequential `getutxent`,
  `pututxline` that overwrites the last-read slot on a `ut_id` match / searches
  forward / appends (the exact contract BusyBox's `libbb/utmp.c update_utmp()`
  positions writes with), append-only `updwtmpx` that never creates wtmp — and
  points `_PATH_UTMP`/`_PATH_WTMP` (in `paths.h` + `utmp.h`) at
  `/var/run/utmp` / `/var/log/wtmp`. Locking is best-effort `flock()`; the
  guest is single-user/single-CPU. `build.sh` applies it idempotently on top of
  the harness's own musl wasm patch (`fetch-musl` step).
- **`patches/musl/0003-setxid-exact-syscall-arity.patch`** — musl's `__setxid()`
  issues every set*id syscall through one generic 3-argument invocation
  (`__syscall(nr, id, eid, sid)`). On wasm, syscalls are **typed indirect
  calls** into the kernel's table — invoking 1-arg `sys_setuid`/`sys_setgid`
  (or 2-arg `sys_setreuid`/`sys_setregid`) through a 3-arg call site is a
  signature mismatch → kernel-mode trap → the "Aiee" panic. (Native ABIs
  silently ignore the extra register args, which is why upstream musl can get
  away with it; the port's other syscall sites pass exact arity by macro.)
  The patch dispatches by `nr` with the exact argument count. Without it,
  *any* program that drops/sets credentials — `login`, `su`, `getty`+login,
  BusyBox suid-applet handling — panics the kernel on first use.
- **`patches/musl/0004-misc-exact-syscall-arity.patch`** — the rest of the
  short-arity syscall sites the #137 audit (`scripts/linux-audit/`) found:
  same trap class as `0003` (wasm typed-call signature mismatch → "Aiee"
  panic). Pads musl's 2-arg `fcntl` invocations to the kernel's 3-arg
  `sys_fcntl64` — the hot one is `__fdopen`'s `F_GETFL`, which made **every
  `fopen(…, "a")` panic the kernel** (confirmed in-guest:
  `awk 'BEGIN{print "x" >> "/tmp/a"}'`); also `dup2(x,x)`, the
  `fchmod`/`fchown`/`fchdir` EBADF probes, and `posix_spawn`'s dup2-onto-self
  — plus 3-arg `openat` (`fchmodat` `AT_SYMLINK_NOFOLLOW` path), 4-arg
  `ppoll` (`pause()`), 0-arg `exit` (`__unmapself`, detached-pthread exit),
  and 5-arg `ptrace` (drop the SPARC-only `addr2`). `fork`'s 2-arg
  `SYS_clone` is deliberately NOT padded: clone/exec/exit-family syscalls are
  host-threaded (`ret_from_fork`/`__libc_clone_callback`), not plain typed
  table dispatches, and fork is verified working — it's allowlisted in the
  audit instead. Rebuilt into `initramfs.cpio.gz` via the
  `linux-wasm-userspace` workflow (cached toolchain).
- **`patches/musl/0005-wasm-per-thread-llvm-tls-block.patch`** — gives each
  cloned thread a real, `__wasm_init_tls`'d TLS block carved below its
  `struct pthread` (sized from the final module's linker TLS globals), instead
  of aliasing `__tls_base` onto the `struct pthread`. The old aliasing only
  "worked" while `__musl_tp` was the program's sole TLS variable (offset 0 over
  the `self` field); any program with real TLS (the C++ runtime, clang)
  corrupted the struct. Flushed out by #139 Gate 0.1 (C++ runtime in-guest).
- **`patches/musl/0006-wasm-seed-page-size-before-ctors.patch`** — seeds
  `__libc.page_size = 4096` at its definition (wasm only). The linux-wasm host
  (`runtime/kernel-worker.js`, `user_executable_run`) runs a program's
  constructors (`__wasm_call_ctors` / init_array) **before** `_start →
  __libc_start_main → __init_libc`, which is what normally sets `page_size`
  from `AT_PAGESZ`. So a heap allocation from a constructor — LLVM's global
  ctors do many — ran with `page_size == 0`; mallocng's `alloc_group` rounds
  the group size up to `page_size` via `needed += -needed & (pagesize-1)`,
  which with `pagesize == 0` wraps `needed` to exactly **0**, so `mmap(…,0,…)`
  fails EINVAL, `malloc` returns 0, and the C++ runtime throws `std::bad_alloc`
  (#139 Gate 0.2 — clang/wasm-ld could not start in-guest; smaller programs
  like cbcpp/BusyBox survived because their small allocations stay in the
  sub-page group path). The seed makes the early-ctor window safe;
  `__init_libc` overwrites `page_size` with the real `AT_PAGESZ` (also 4096)
  moments later. Verified locally: poking `page_size = 4096` into the guest
  before ctors made `wasm-ld --version` print `LLD 18.1.2` and exit 0.
- **musl `SA_RESTORER` / `k_sigaction` ABI skew — DIAGNOSED, fix DEFERRED (#139).**
  The wasm signal model never uses a userspace restorer trampoline (the kernel
  sets `_TIF_DELIVER_SIGNAL` and the host bridge `runtime/kernel-worker.js` calls
  the user module's `__libc_handle_signal()`, which runs `__restore_rt` itself),
  yet musl-wasm defines `SA_RESTORER`, so `struct k_sigaction` (gated in
  `src/internal/ksigaction.h`) carries a 4-byte `restorer` field the kernel's
  uapi `struct sigaction` lacks (asm-generic, `SA_RESTORER` undefined for wasm).
  The kernel reads musl's restorer pointer as the first 4 bytes of `sa_mask`,
  corrupting the per-handler signal mask on every `sigaction()` with a handler.
  A patch dropping the define (was `0007`) was tried and **reverted**: realigning
  the mask made busybox `init` actually receive a deliverable signal (e.g.
  SIGCHLD) and invoke a handler — but the **initramfs busybox is linked WITHOUT
  the `__set_tls_base`/`__libc_handle_signal` exports** (its link lives in the
  upstream linux-wasm harness's `build-busybox` step, not pc's `build.sh`), so
  the host bridge throws `__libc_handle_signal() not defined` → init dies →
  kernel panic at boot. The misaligned mask had been *accidentally suppressing*
  handler invocation. So re-landing the mask fix is a package deal: it needs the
  busybox link to also export those two symbols (upstream-harness change). Until
  then the mask stays misaligned — harmless for Gate 0.2 (clang doesn't rely on
  signal masks) and the dep builds. The in-guest probe `scripts/linux-demo/sigtest/`
  still stands: it confirms the Nix-critical paths (sync delivery; async timer
  signal → `-EINTR`) work for a binary that DOES export the two symbols.
  Separately-known: `SA_SIGINFO` (3-arg) delivery reads `info_param` as NULL even
  though the kernel stores the flag — a 3-arg handler is mis-invoked 1-arg.
- **BusyBox can't service signals — `__libc_handle_signal`/`__set_tls_base` not
  exported (#139, latent).** The host bridge delivers a signal by calling those
  two musl symbols on the user module, but the upstream harness links BusyBox via
  `tools/fake-llvm` with `--export-all` + the default `--gc-sections`: nothing in
  BusyBox *references* `__libc_handle_signal` (only the host does), so it's
  garbage-collected before `--export-all` can export it. When init actually
  invokes a handler the bridge throws `__libc_handle_signal() not defined` → init
  dies → "Attempted to kill init" panic. This stayed hidden as long as BusyBox's
  signal *delivery* was itself broken (e.g. a wrong sa_mask, or a pre-fix syscall
  arity), so no handler ever fired. A routine `build-busybox` initramfs rebuild
  (which picked up a musl fix that made delivery work) surfaced it — the rebuilt
  `initramfs.cpio.gz` panics at boot while the prior one (built before the fix)
  boots clean. **Stopgap:** the committed `initramfs.cpio.gz` is pinned to the
  last boot-clean build (the kernel ABI in `vmlinux.wasm` is unchanged, so it's
  compatible) — fine for Gate 0.2, which never needs BusyBox signal handlers.
  **Proper fix (deferred to the Nix work, where userspace signals matter):** add
  `--export-if-defined=__libc_handle_signal --export-if-defined=__set_tls_base`
  to the BusyBox link (the `fake-llvm` `get_linker_flags`, or BusyBox's
  `CONFIG_EXTRA_LDFLAGS` in the harness), then rebuild — the same export set the
  cbcpp/guest-clang recipe already carries (`build.sh build_guest_clang`).
- **`pc-init`** — the initramfs `/init`: mounts devtmpfs + pc's VFS at `/mnt/pc`
  over 9P (`trans=cb`), seeds `/etc/passwd` + `/etc/group` + empty
  `/var/run/utmp` + `/var/log/wtmp`, writes an `/etc/inittab` running
  a throttled file-backed `syslogd` (`/var/log/messages`, 16KB rotate —
  no `-C`: the shm ring needs SYSVIPC which this kernel lacks, and a dying
  respawn line storms unthrottled BusyBox init; keeps login(1)'s per-session
  records off the consoles) plus a
  `getty -L -i -n -l /bin/autologin 0 hvcN` chain on each `/dev/hvcN`
  (`/bin/autologin` = `exec login -f root`, so each console boots straight to a
  root shell **and** the session is registered in utmp — that's what
  `wall`/`who`/`w` walk), then hands off to BusyBox `init`.
- **`runtime/`** — the JS host that loads the kernel: `kernel-host.js`
  (main-thread orchestrator: shared `WebAssembly.Memory` + one Web Worker per
  CPU/task) and `kernel-worker.js` (the per-task worker), **adapted** from
  linux-wasm's `runtime/linux.js` / `linux-worker.js` (GPL-2.0). pc's additions
  (marked in-file) thread the SAB 9P ring into each task worker so
  `wasm_driver_9p_request` reaches our 9P server. `js/linux/boot.js` drives it.

We track upstream `master`/`wasm-7.0` and carry these as a thin patch rather
than a hard fork; upstreaming `trans_cb` is plausible (their roadmap lists
driver support).

## Verified

Building the committed artifacts (2026-06-10; `vmlinux.wasm` rebuilt for the
`patches/0004` single-CPU pin, the `patches/0001` per-connection `cid`, and
`CONFIG_FILE_LOCKING`; `initramfs.cpio.gz` + the musl sysroot rebuilt
2026-06-11 — latest via the `linux-wasm-userspace` workflow on the cached
toolchain — with all four `patches/musl/` patches: clone varargs/tls/ctid,
file-backed utmp, exact-arity set*id, exact-arity misc (#137) — plus the
getty/login/syslogd `pc-init`; kernel binary unchanged from main's) confirmed
end-to-end:

- the patched LLVM 18 builds from source;
- `net/9p/trans_cb.o` **compiles** against the real Linux 7.0 9P API and is a
  valid wasm object whose only undefined symbols are `p9_client_cb`,
  `v9fs_register_trans` (9P core) and **`wasm_driver_9p_request`** (our host import);
- it **links into `vmlinux.wasm`** (present in `net/9p/built-in.a`), and the
  final kernel module **imports `wasm_driver_9p_request`** from the host (in the
  wasm import section, alongside `wasm_driver_hvc_get`);
- the `cb` transport (`MODULE_ALIAS_9P("cb")` → `9p-cb`) registers at boot;
- BusyBox + musl + the `pc-init` initramfs build and package cleanly.

- the `patches/musl/0004` rebuild is verified in-guest: the previously
  kernel-killing `awk 'BEGIN{print "x" >> "/tmp/a"}'` (2-arg fcntl from
  `fopen "a"`) now appends correctly; the wall/writes/threads suites pass;
  and `scripts/linux-demo/applet-sweep.mjs` runs all 397 BusyBox applets in
  one boot with **zero kernel panics** (the static audit
  `scripts/linux-audit/syscall-arity.mjs` reports zero active mismatches).

The JS↔kernel contract is additionally unit-tested headless end-to-end
(`js/linux/ninep/*.test.js`), including the `wasm_driver_9p_request` marshalling.

## Rebuilding

```sh
# Prereqs (NOT in the default cloud container — like vendor/doom, vendor/wren):
apt-get update && apt-get install -y \
    git clang lld cmake ninja-build flex bison bc cpio zstd gzip xz-utils python3 rsync
vendor/linux-wasm/build.sh        # full build (= `build.sh all`)
```

`build.sh` is the literal sequence that produced the committed artifacts: clone
the harness (`LW_REF`), build LLVM, fetch + patch + 9P-config + build the kernel,
fetch musl, mirror-clone + patch BusyBox, install `pc-init`, build the userspace,
and copy the artifacts here. Override `LW_VARIANT` (`wasm32_nommu` default, or
`wasm64_nommu`), `LW_JOBS`, `LW_REF`, `BUSYBOX_REF`, or `LW_WORK` via env.

### Toolchain cache + partial rebuilds (issue #129)

The patched LLVM is ~90% of a cold build (~2h). The manual-dispatch workflow
`.github/workflows/linux-wasm-toolchain.yml` builds it once on GH Actions and
attaches `llvm-<sha12>-linux-x64.tar.zst` to the rolling release
`linux-wasm-toolchain` on this repo; `build.sh` downloads + unpacks it (needs
`gh` authed or `GITHUB_TOKEN` — the repo is private) before falling back to a
source build. The asset name is keyed by the pinned LLVM commit (`LLVM_REF`),
so moving the pin self-invalidates the cache — re-run the workflow after.

**The toolchain cache is NOT the LLVM source.** The asset above holds only the
install tree (`install/llvm/`); anything that compiles the LLVM *runtimes* —
`build.sh cxx` (#139's guest libc++ stack) — needs the source tree too. That
is cached on the same rolling release as `llvm-src-<sha12>.tar.zst` (a pristine
`git archive` of the pinned commit, also keyed by `LLVM_REF`):
`ensure_llvm_src` restores it, falls back to a depth-1 fetch of the pinned
commit on a miss, and — with `LW_UPLOAD_LLVM_SRC=1`, which the CI workflows
set — re-uploads the archive so the cache self-populates. pc's
`patches/llvm/` are applied after restore (per-patch reverse-check), so the
cached archive stays pristine. `build.sh llvm-src` runs just this step.

**Guest compiler (#139 Gate 0.2).** `build.sh guest-clang` cross-compiles the
pinned LLVM's clang + lld *to the guest ABI* (`wasm32-linux-musl`, WebAssembly
backend only, single-threaded, MinSizeRel, cbcpp-style PIC/`-shared` link
against the `cxx` sysroot). The result is far too big to commit:
`.github/workflows/linux-wasm-clang.yml` builds it, uploads
`clang-guest-<sha12>-<recipe>-<variant>.tar.zst` to the same rolling release,
and runs the in-guest `clang --version` probe
(`scripts/linux-demo/exec-clang.mjs`) right in the job, so token-less sessions
read the verdict from the log. The asset is keyed by the LLVM pin **plus a
hash of the build recipe** (`build_guest_clang` + `build_cxx` function bodies
+ the llvm/musl patch sets — `guest_clang_recipe_hash`, #210), and
`build.sh guest-clang` *restores* it instead of rebuilding when one exists for
the current key — skipping the toolchain/userspace/cxx prerequisites entirely,
so a probe-only push completes the workflow in ~10 min while any recipe or
patch edit self-invalidates and rebuilds (~3h).

Scope a rebuild to what actually changed:

```sh
vendor/linux-wasm/build.sh kernel      # kernel patches / pc.config → vmlinux.wasm
vendor/linux-wasm/build.sh userspace   # musl/BusyBox changes → initramfs.cpio.gz
                                       #   (kernel *headers* only — no vmlinux compile;
                                       #    ~10 min with a cached toolchain)
vendor/linux-wasm/build.sh initramfs   # pc-init / inittab tweaks → repack only
                                       #   (seconds, no compiler; needs a prior
                                       #    userspace build in the workspace)
```

Do not hand-edit `vmlinux.wasm` / `initramfs.cpio.gz` — re-run `build.sh`. The
editable sources are `patches/`, `pc.config`, and `pc-init`.
