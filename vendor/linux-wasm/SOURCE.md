# vendor/linux-wasm

A real Linux kernel compiled to WebAssembly (architecture port, not emulation),
plus a musl/BusyBox userspace and an in-guest Nix + C/C++ toolchain, for pc's
**Linux** app (ticket #74, V2 — see `docs/linux.md`). These are **vendored
build outputs**: pc loads them as-is and never builds them itself.

## How these artifacts are built — the `nix-wasm` repo

Everything here is produced by the **[`nix-wasm`](https://github.com/codebutler/nix-wasm)**
repo, which builds the entire `wasm32-linux-musl` NOMMU guest — kernel,
userspace, toolchain, and `nix.wasm` — **entirely through Nix derivations**
(no hand-rolled build scripts). To regenerate an artifact, build it there and
copy the output into this directory; pc carries no build harness of its own.

| nix-wasm target | produces | vendored here as |
|---|---|---|
| `nix build .#kernel` | the kernel | `vmlinux.wasm` |
| `nix build .#wasm-initramfs` | musl + BusyBox + init | `initramfs.cpio.gz` |
| `nix build .#wasm-base-squashfs` | the base wasm-system closure (userspace: busybox/init/getty/GTK/fonts/**nix + ash**) as one zstd **squashfs** image | `base.squashfs` — **NOT vendored**, hosted on R2 (see below) |
| `nix build .#wasm-binary-cache` | the compiler toolchain (`clang`, `wasm-ld`, `cc`, `c++`, `make`) as a standard Nix binary cache | `nix-cache/` |

The base `/nix` is now served as a **squashfs image** the guest mounts read-only
off a **virtio-blk** device (the NixOS-live-ISO model), replacing the old
`store.json` + `store-content/` manifest (nix-wasm #43). The **compiler toolchain
is no longer in the base image** — it's published as the `nix-cache/` binary cache
and **installed on demand in-guest** with `nix-env -iA guest-clang-wasm32 guest-cc` (substitution,
exactly as real Nix does). `nix build .#{nix-wasm,guest-clang,guest-cc,guest-cxx,cc-sysroot,make-wasm}`
still build the individual pieces for inspection.

The **base.squashfs (~53 MB) is hosted on R2, not vendored in git**: the Linux app
downloads it once via the disc-package installer (`ensurePackageBytes("linux-base")`
→ Setup wizard + sha256 verify + version/update + offline persistence) and feeds
the raw bytes to the guest's virtio-blk device. It is **not** mounted as a pc
`/Discs` volume — Linux mounts the squashfs itself. See `js/packages/registry.js`
(the `linux-base` entry) and `js/linux/kernel-service.js`.

> The earlier in-tree build path (a `build.sh` driving a patched LLVM-18 from
> joelseverin's forks, with kernel/musl/BusyBox patches under `patches/`, plus
> the `linux-wasm-{toolchain,kernel,userspace,cbcpp,clang}` CI workflows that
> rebuilt-and-committed artifacts) was **removed** once `nix-wasm` took over the
> build. The patch sources now live in `nix-wasm/patches/{kernel,musl,busybox,llvm}/`
> (rebased to LLVM-21); their effects are baked into the vendored binaries.

## Artifacts pc loads

| File | What |
|---|---|
| `vmlinux.wasm` | the kernel (Linux 7.0 wasm arch port, `039e5f3e`) with the `trans_cb` 9P transport built in |
| `initramfs.cpio.gz` | musl + BusyBox userspace + init |
| `base.squashfs` | **(not vendored — R2)** the base wasm-system store as a zstd squashfs; the guest mounts it read-only off virtio-blk as the `/nix` overlay lowerdir. Downloaded on demand via the disc-package installer. |
| `nix-cache/` | the compiler-toolchain Nix binary cache (`nix-cache-info` + `*.narinfo` + `nar/` + `pkgs.nix`), served over 9P at `/nix-cache` for in-guest `nix-env -iA <pkg>` substitution (real package names, e.g. guest-clang-wasm32/guest-cc/make-wasm32) |
| `runtime/index.js` (entry) | the full JS engine synced from nix-wasm's `runtime/` package. Entry exports `bootNixSystem` / `bootLinux` / `makeConsoleSession` / `createNixStore` / `createNixCacheExport` / `MemVfs`. Sub-modules: `boot.js`, `session.js`, `nix-cache.js`, `make-worker.js`, `kernel-host.js` (main-thread orchestrator), `kernel-worker.js` (per-task Web Worker), `virtio/` (device models incl. `blk-device.js` for the squashfs), and `ninep/` (9P server). pc no longer owns this JS — it is entirely upstream from nix-wasm. |

## Provenance — upstream pins (tracked in `nix-wasm`)

| Component | Upstream | Pin |
|---|---|---|
| LLVM (stock + patched `wasm-ld`/libllvm MC) | `llvmPackages_21` (nixpkgs) | LLVM 21 |
| Kernel | https://github.com/joelseverin/linux (wasm arch port) | `7.0-039e5f3e` |
| musl + BusyBox | nixpkgs `wasm32-unknown-linux-musl` crossSystem (static) | — |
| Nix | https://github.com/NixOS/nix | `2.34.7` |

Upstream is dual-author work (Joel Severin's port rebased on 7.0, with parts
from Tom Bell's https://github.com/tombl/linux). GPL-2.0; `LICENSE` is the
kernel's COPYING.

## What pc adds — the 9P transport (kernel)

The design (`docs/linux.md` §9) mounts pc's VFS into Linux over **9P**. The
kernel reuses its in-tree `v9fs` client; nix-wasm's `patches/kernel/0001-9p-trans_cb.patch`
adds only the transport — `net/9p/trans_cb.c`, a `p9_trans_module` named `cb`
whose `.request()` calls one Wasm host import, `wasm_driver_9p_request(cid, …)`.
Each mount is its own `p9_client` tagged with a unique connection id (`cid`), so
several mounts sharing the one ring (`/mnt/pc` + `/nix`) get isolated 9P state.
The blocking and the real 9P work happen JS-side, in the vendored `runtime/ninep/`:
`host-call.js` (the import → `ring.clientRequest`), `transport.js` + `ring.js`
(the SAB ring + 9P-server worker loop), `server.js` (9P2000.L ↔ `vfs.*`, keyed
per-connection). The companion kernel patches add multi-console hvc
(`/dev/hvc0..7`), TIOCSWINSZ, single-CPU task pinning, larger kernel/user
stacks, and `ARCH_FORCE_MAX_ORDER` for NOMMU exec of large binaries; the musl
patches fix wasm syscall arity, clone varargs/TLS, and a file-backed utmp. All
of these live in `nix-wasm/patches/`.

The entire `runtime/` JS engine (orchestrator, workers, 9P server, Nix store/cache
wiring) is now **upstream** in nix-wasm's `runtime/` package — pc no longer owns
or modifies it. It is synced here by `nix-wasm/runtime/sync-to-pc.sh` (see the
`<!-- runtime-sync -->` provenance line at the bottom of this file).

## Verifying the vendored artifacts

The JS↔kernel contract is unit-tested in the **nix-wasm** repo's `runtime/`
package (`bun test`): 9P codec, VFS-backed server, ring + transport loop,
host-call marshalling, and the `/Ctl` bridge. The kernel boots and exercises the
9P bridge via nix-wasm's `runtime/node/smoke.mjs` (full nix system boot over a
real VFS mount) and the `runtime/web/` browser demo. pc's surviving checks are
`js/linux/ctl-bridge.test.js` (ctl-device↔9P-server bridge, runs under
`bun test js/`) and the app-level Playwright harnesses in
`scripts/linux-demo/` (`close-crash.mjs`, `survives-close.mjs`,
`shoot-newtab-menu.mjs`).

<!-- runtime-sync --> Engine synced from nix-wasm@dea6b90 on 2026-06-24.

> Local-ahead (Phase 4e, 2026-06-19): `boot.js` (expose `pushIn` on the handle —
> surfaces `os.wayland_push_in` for async server→guest events) and `kernel-worker.js`
> (gated `wayland_in RX` log + corrected KNOWN-LIMITATION comment on the idle-worker
> scheduler) carry pc-local edits mirrored into `~/Code/nix-wasm/runtime/` but not yet
> committed/synced upstream. Re-sync once nix-wasm lands them. The fd-payload SAB
> extension noted earlier is also still ahead of nix-wasm@26e2063.

<!-- initramfs-sync --> `initramfs.cpio.gz` re-vendored from nix-wasm@67d0713 on 2026-06-21 — **full reproducible `.#wasm-initramfs` from the committed flake** (networking: udhcpc auto-config). The baked `/init` configures `eth0` via busybox `udhcpc` at boot (before the init handoff; both nix-system and busybox-only boots come up networked), and the initramfs ships the udhcpc lease script at `/usr/share/udhcpc/default.script` plus the NAK-case handler. This is the unmodified `nix build .#wasm-initramfs` output at that commit (~23 MB gzipped) — it includes all `extraBins` from the flake (Wayland dev binaries: wl-eyes, weston-flowers, wltest, waylandproxyd, wlclient, wlhandshake, wl-anim, plus GTK/pango/glib/galculator test bins). Reproducible from the committed nix-wasm flake with no hand-trimming. Verified: `net-spike.mjs` PASS (host→guest ping OK, guest→host ping OK, guest→host TCP OK) against vmlinux.wasm from net-spike-artifacts. Kernel unchanged.

<!-- store-sync --> `store.json` (+ `store-content/`) re-vendored from nix-wasm@27fdd56 on 2026-06-20 (`nix build .#wasm-store-manifest`). Brings nix-wasm#15 (bb04f30): busybox lineedit on the forkshell ash that is promoted to the interactive `/bin/sh` — tab completion, arrow-key editing, history, reverse-search, UTF-8 column awareness — plus default-colored `ls`. The prior store closure was built before that commit, so the vendored `/bin/sh` had no lineedit and tab completion did nothing. Only inlined small files changed (ash/busybox/etc); the large toolchain blobs in `store-content/` are content-identical. Kernel + initramfs unchanged.
