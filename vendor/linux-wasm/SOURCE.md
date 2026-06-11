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
  well-exercised cooperative mode). A terminal needs no SMP parallelism. (A deep
  residual reap race under synthetic extreme load — 8 terminals all hammering —
  remains; tracked in our issue #118, not upstreamed.)
- **`patches/musl-0001-clone-varargs-tls-ctid.patch`** — fixes musl's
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
- **`pc.config`** — enables `CONFIG_NET` / `NET_9P` / `NET_9P_CB` / `9P_FS`, plus
  `CONFIG_DEVTMPFS` / `DEVTMPFS_MOUNT` so `/dev/hvc0..7` exist for the per-console
  shells, plus `CONFIG_FILE_LOCKING` (flock/fcntl — sqlite et al; off in the base
  tinyconfig). (`build.sh` applies these via `scripts/config`; `pc.config` mirrors them
  for reference.)
- **`pc-init`** — the initramfs `/init`: mounts devtmpfs + pc's VFS at `/mnt/pc`
  over 9P (`trans=cb`), writes an `/etc/inittab` respawning a shell on each
  `/dev/hvcN`, then hands off to BusyBox `init`.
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
`CONFIG_FILE_LOCKING`; `initramfs.cpio.gz` + the musl sysroot rebuilt for
`patches/musl-0001`) confirmed end-to-end:

- the patched LLVM 18 builds from source;
- `net/9p/trans_cb.o` **compiles** against the real Linux 7.0 9P API and is a
  valid wasm object whose only undefined symbols are `p9_client_cb`,
  `v9fs_register_trans` (9P core) and **`wasm_driver_9p_request`** (our host import);
- it **links into `vmlinux.wasm`** (present in `net/9p/built-in.a`), and the
  final kernel module **imports `wasm_driver_9p_request`** from the host (in the
  wasm import section, alongside `wasm_driver_hvc_get`);
- the `cb` transport (`MODULE_ALIAS_9P("cb")` → `9p-cb`) registers at boot;
- BusyBox + musl + the `pc-init` initramfs build and package cleanly.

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
