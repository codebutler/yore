# vendor/linux-wasm

A real Linux kernel compiled to WebAssembly (architecture port, not emulation),
plus a musl/BusyBox userspace and an in-guest Nix + C/C++ toolchain, for pc's
**Linux** app (ticket #74, V2 — see `docs/linux.md`). These are **vendored
build outputs**: pc loads them as-is and never builds them itself.

## How these artifacts are built — the `nix-wasm` repo

Everything here is produced by the **[`nix-wasm`](https://github.com/codebutler/nix-wasm)**
repo, which builds both supported `wasm32-linux-musl` process models: the default
checked software-MMU/real-fork guest and the selectable NOMMU guest. Both are
produced **entirely through Nix derivations** (no hand-rolled build scripts). pc
carries no build harness of its own.

The guest is delivered to pc as a **versioned `linux` channel image on R2**
(see [Republish the guest](#republish-the-guest-end-to-end-runbook) below).
Only the JS engine (`runtime/`) is vendored in git.

| nix-wasm target | produces | delivered as |
|---|---|---|
| `nix build .#linux-image` | the default MMU channel image (kernel + initramfs + squashfs bundled) | `packages/linux/<mmu-v>/linux.iso` on R2 — fetched at runtime via `js/packages/linux-channel.js` |
| `nix build .#linux-image-nommu` | the selectable NOMMU channel image | `packages/linux/<nommu-v>/linux.iso` on R2 |
| `nix build .#wasm-binary-cache` | the compiler toolchain (`clang`, `wasm-ld`, `cc`, `c++`, `make`) as a standard Nix binary cache | `packages/linux/<v>/nix-cache/` on R2 — served over 9P for in-guest `nix-env -iA <pkg>` |
| `runtime/` engine JS | the JS host (kernel orchestrator, 9P server, virtio devices, Nix store/cache wiring) | **vendored in git** under `vendor/linux-wasm/runtime/` via `runtime/sync-to-pc.sh` |

The individual build pieces (`nix build .#{kernel,wasm-initramfs,wasm-base-squashfs,
wasm-binary-cache,nix-wasm,guest-clang,guest-cc,guest-cxx,cc-sysroot,make-wasm}`)
are still available for inspection and local dev in nix-wasm.

> The earlier in-tree build path (a `build.sh` driving a patched LLVM-18 from
> joelseverin's forks, with kernel/musl/BusyBox patches under `patches/`, plus
> the `linux-wasm-{toolchain,kernel,userspace,cbcpp,clang}` CI workflows that
> rebuilt-and-committed artifacts) was **removed** once `nix-wasm` took over the
> build. The patch sources now live in `nix-wasm/patches/{kernel,musl,busybox,llvm}/`
> (rebased to LLVM-21); their effects are baked into the channel image.

## Artifacts pc loads

| File/source | What |
|---|---|
| `packages/linux/<mode-v>/linux.iso` (R2, runtime fetch) | a versioned MMU or NOMMU channel image: kernel (`vmlinux.wasm`) + initramfs (`initramfs.cpio.gz`) + base wasm-system squashfs (`base.squashfs`) bundled with a `manifest.json`. `resolveLinuxChannel` selects it from `packages/linux/latest.json`; the legacy top-level fields remain the MMU entry. |
| `packages/linux/<v>/nix-cache/` (R2, 9P-served) | the compiler-toolchain Nix binary cache (`nix-cache-info` + `*.narinfo` + `nar/` + `pkgs.nix`), served over 9P at `/nix-cache` for in-guest `nix-env -iA <pkg>` substitution (e.g. guest-clang-wasm32/guest-cc/make-wasm32). |
| `runtime/index.js` (vendored in git) | the full JS engine synced from nix-wasm's `runtime/` package. Entry exports `bootNixSystem` / `bootLinux` / `makeConsoleSession` / `createNixStore` / `createNixCacheExport` / `MemVfs`. Sub-modules: `boot.js`, `session.js`, `nix-cache.js`, `make-worker.js`, `kernel-host.js` (main-thread orchestrator), `kernel-worker.js` (per-task Web Worker), `virtio/` (device models incl. `blk-device.js` for the squashfs), and `ninep/` (9P server). pc no longer owns this JS — it is entirely upstream from nix-wasm. |

## Republish the guest (end-to-end runbook)

A guest change reaches the live site WITHOUT a YoreOS deploy — it republishes the
`linux` channel on R2:

1. **Build** (nix-wasm): `nix build .#linux-image`,
   `nix build .#linux-image-nommu`, and `nix build .#wasm-binary-cache`.
   Make sure nix-wasm CI has pushed the wasm closure to Cachix
   (`nix-wasm.cachix.org`) — the guest now substitutes the heavy nars FROM Cachix
   (nix-wasm#78), so they must be present there (spot-check:
   `curl -I https://nix-wasm.cachix.org/<storehash>.narinfo` → 200).
2. **Upload** each image under its content-hash version:
   `packages/linux/<mmu-v>/linux.iso` and
   `packages/linux/<nommu-v>/linux.iso`. From the `.#wasm-binary-cache`
   tree upload ONLY `pkgs.nix` + `paths.nix` to
   `packages/linux/<mmu-v>/nix-cache/`
   (`wrangler r2 object put … --remote`). Do NOT upload the `nar/` tree, the
   `*.narinfo`, or `nix-cache-info` — those are served from Cachix through the
   worker's `/cachix/<mmu-v>` proxy (nix-wasm#78), so duplicating them to R2 is the
   waste this removed. (`pkgs.nix`/`paths.nix` are nix-wasm-specific catalogs not
   in Cachix, so they stay in R2.)
3. **Flip** the pointer: overwrite `packages/linux/latest.json` with schema 2,
   `defaultVariant: "mmu"`, and `variants.{mmu,nommu}` entries. Retain the MMU
   entry's `version`, image, `minEngine`, and `nixCacheBaseUrl` at top level for
   old pc clients. Set the cache URL to the **worker proxy** route
   `https://pc-previews.eric-c6b.workers.dev/cachix/<mmu-v>` (NOT the old
   `…/packages/linux/<mmu-v>/nix-cache`). That route serves `pkgs.nix`/`paths.nix` from
   R2 and `nix-cache-info`/`*.narinfo`/`nar/*` from Cachix as one unified store, so
   the guest's single-baseUrl `nix-cache.js` works unchanged. The proxy route must
   be live first (deploy `infra/preview-worker` — `cd infra/preview-worker &&
   bunx wrangler deploy`). Served `no-cache`, so clients pick it up immediately;
   installed clients see the Setup "Update" prompt on next open.
4. **Bump `ENGINE_ABI`** (nix-wasm `runtime/abi.js`) ONLY when
   the change is an incompatible engine↔guest ABI break. For an ABI bump, change
   the release order: sync the engine with `runtime/sync-to-pc.sh`, deploy YoreOS,
   and verify that deployment before uploading or flipping the channel pointer.
   `minEngine` will exceed older cached engines, which correctly show "reload
   YoreOS". Never publish an ABI-bumped image before its matching engine is live.

The nix-wasm `publish-linux-channel` workflow performs steps 1–3 atomically; no
YoreOS code change is needed for a normal guest republish.

**Which artifact carries a guest change?** The inittab and guest `/etc` live in
`base.squashfs` (via `userspace/init.nix → toplevel.nix → base-squashfs.nix`),
NOT the initramfs — so an `init.nix` change republishes through `.#linux-image`'s
squashfs member.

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

## What YoreOS adds — the 9P transport (kernel)

The design (`docs/linux.md` §9) mounts Yore's VFS into Linux over **9P**. The
kernel reuses its in-tree `v9fs` client; nix-wasm's `patches/kernel/0001-9p-trans_cb.patch`
adds only the transport — `net/9p/trans_cb.c`, a `p9_trans_module` named `cb`
whose `.request()` calls one Wasm host import, `wasm_driver_9p_request(cid, …)`.
Each mount is its own `p9_client` tagged with a unique connection id (`cid`), so
several mounts sharing the one ring (`/mnt/yore` + `/nix`) get isolated 9P state.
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
real VFS mount) and the `runtime/web/` browser demo. YoreOS's surviving checks are
`js/linux/ctl-bridge.test.js` (ctl-device↔9P-server bridge, runs under
`bun test js/`) and the app-level Playwright harnesses in
`scripts/linux-demo/` (`close-crash.mjs`, `survives-close.mjs`,
`shoot-newtab-menu.mjs`).

<!-- runtime-sync --> Engine synced from nix-wasm@d02e11f on 2026-08-17.
<!-- runtime-sync --> `runtime/{boot,kernel-host,kernel-worker}.js` and
`runtime/virtio/wl-device.js` (+ the `wayland` JSDoc line of
`boot-nix-system.js`) from nix-wasm@1fbc67b (codebutler/nix-wasm#249, merged; virtio-wl
pipes for clipboard transfers) on 2026-10-16. Copied file by file rather than
by `sync-to-pc.sh`, which would drop the pending-upstream edits below.
<!-- pending-upstream --> `runtime/boot-nix-system.js`: bytes-mode with `nix: true`
and no `squashfs` used to call `new URL("base.squashfs", null)` (`Invalid base
URL`). Schema-3 preseeded images omit squashfs because the system is already on
the state disk. Guard: only fetch `base.squashfs` when `baseUrl` is set. Push
this to codebutler/nix-wasm before the next `sync-to-pc.sh`.

<!-- initramfs-sync --> `initramfs.cpio.gz` re-vendored from nix-wasm@67d0713 on 2026-06-21 — **full reproducible `.#wasm-initramfs` from the committed flake** (networking: udhcpc auto-config). The baked `/init` configures `eth0` via busybox `udhcpc` at boot (before the init handoff; both nix-system and busybox-only boots come up networked), and the initramfs ships the udhcpc lease script at `/usr/share/udhcpc/default.script` plus the NAK-case handler. This is the unmodified `nix build .#wasm-initramfs` output at that commit (~23 MB gzipped) — it includes all `extraBins` from the flake (Wayland dev binaries: wl-eyes, weston-flowers, wltest, waylandproxyd, wlclient, wlhandshake, wl-anim, plus GTK/pango/glib/galculator test bins). Reproducible from the committed nix-wasm flake with no hand-trimming. Verified: `net-spike.mjs` PASS (host→guest ping OK, guest→host ping OK, guest→host TCP OK) against vmlinux.wasm from net-spike-artifacts. Kernel unchanged.

<!-- store-sync --> `store.json` (+ `store-content/`) re-vendored from nix-wasm@27fdd56 on 2026-06-20 (`nix build .#wasm-store-manifest`). Brings nix-wasm#15 (bb04f30): busybox lineedit on the forkshell ash that is promoted to the interactive `/bin/sh` — tab completion, arrow-key editing, history, reverse-search, UTF-8 column awareness — plus default-colored `ls`. The prior store closure was built before that commit, so the vendored `/bin/sh` had no lineedit and tab completion did nothing. Only inlined small files changed (ash/busybox/etc); the large toolchain blobs in `store-content/` are content-identical. Kernel + initramfs unchanged.
