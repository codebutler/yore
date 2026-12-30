# Linux (terminal V2) — real linux-wasm kernel, VFS over 9P

> **Status doc — keep this current.** Living record of the V2 Linux effort
> (issue #74): the architecture as built, what's verified, and what remains.
> Update the **Status at a glance** table and **Remaining work** section whenever
> a phase moves. The original 3000-line design spec lived on an unmerged branch
> (`claude/practical-bardeen-ZKwl3`) and never landed; this as-built doc replaces
> it and is what the `docs/linux.md §N` references in the code now point at (see
> the **Section map** at the bottom).
>
> **Last updated:** 2026-12-16 (**9P2000.L guest root hardening, host rollback, MMU softmmu fix, and E2E fixes, #2562**).
> Hardened the default 9P2000.L guest root stack and verified both Linux E2E
> acceptance lanes live after PR #2853:
> - **Writable 9P frame serialization & fast cached-dir sync-handle OPFS writes:**
>   `sdk/lib/linux/internal/ninep-root-worker-runtime.ts` serializes 9P frames
>   in strict FIFO order on writable mounts (`linuxroot`) so pipelined
>   `unkernel` `WINDOW=16` bursts (`Tclunk` flush, `Tsetattr`, `Tlcreate`,
>   `Tsymlink`, `Twalk`) cannot race on `LinuxRootFs` dentries or OPFS exclusive
>   handles, while keeping read-only mounts (`nixstore`) concurrent so parallel
>   lookups coalesce lazy NAR fetches. `sdk/lib/linux/internal/ninep-root-worker.ts`
>   passes `supportsCreateWritable: false` when `createSyncAccessHandle` is
>   available, caches OPFS directory handles (with stale-handle retry), and
>   avoids opening an exclusive `SyncAccessHandle` for already-empty 0-byte
>   placeholders — accelerating cold Debian seeding by ~6x–12x.
> - **Reload file-size persistence under `cache=loose`:** `LinuxRootFs`
>   (`sdk/lib/linux/internal/linux-root-fs.ts`) now persists `attrs.size` on
>   regular-file MetaStore rows and hydrates any legacy row lacking `attrs.size`
>   via a one-time OPFS `stat()` on first `lookup`/`getattr`, preventing
>   `/nix/store` (`cache=loose`) binaries from reloading as 0 bytes
>   (`switch_root: can't execute '/bin/sh': Exec format error`) after reload.
> - **MMU `own_pt_base` race under async 9P IRQs:** `vendor/linux-wasm/runtime/kernel-worker.ts`
>   now records `own_pt_base` immediately in `wasm_load_executable()`, refuses
>   to let `switch_mm()`'s `__mmu_set_pt_base()` clobber `user_executable_params.pt_base`
>   with a foreign PGD when a forked child schedules out during `ret_from_fork`
>   or `__mmu_start()`, and tracks `active_mmu_pt_base` so `serialize_me()`
>   restores the task's own PGD even before `user_executable_program` is assigned.
> - **Worker-side purge & 9P generation rollback:** added a worker-side `purge`
>   op (`ninep-root-protocol.ts` / `ninep-root-worker-runtime.ts` /
>   `ninep-root-profile.ts`) so `resetLinux` clears both OPFS and `yore-files`
>   IndexedDB rows cleanly without requiring a page reload, and implemented
>   `rollbackNinePRootGeneration()` so `rollbackLinux()` switches
>   `/nix/var/nix/profiles/system` atomically under default 9P root.
> - **Debian readiness & diagnostics:** `sdk/platform/vendors/unkernel/engine-worker-core.ts`
>   sets `requestTimeout: 120_000` ms on `root9p` / `nixstore` raw 9P handlers,
>   `60_000` ms on `pty-open`, and `900_000` ms on `guest-ready-check`, detects
>   initramfs `base_shell` fallback (`upper=none` in `/run/kw-base`) loudly at
>   boot, and always logs PTY errors.
> - **E2E lanes:** `scripts/e2e/linux-debian.mjs` fails fast if the shell
>   reports `[Linux could not open or continue this shell]`, dumps browser
>   console/errors on failure, and pierces shadow roots in `pressInstallerNext()`
>   for the retained Installer UI. `scripts/e2e/linux-persistence.mjs` guards
>   its `addInitScript` on opaque-origin `about:blank` navigations, fails fast
>   on guest kernel panics, and verifies direct YoreFS persistence,
>   `/run/current-system/boot/manifest.json` (`yorenix#272`), generation 2 +
>   host rollback, per-mode isolation, and reset/reseed under default 9P root
>   (while preserving legacy block-disk assertions when `yore.linux.ninepRoot="0"`).
>
> **Previously** (2026-12-15, **Linux 9P root Phase 4b — re-vendored `unkernel@c4ca580` (`v0.3.0-261215-c4ca580`), 9P2000.L guest root enabled BY DEFAULT on both engines, live dual-engine E2E verified, closes #2562**).
> Re-vendored `vendor/unkernel/` from `codebutler/unkernel` release
> `v0.3.0-261215-c4ca580` (`c4ca580d17a289cbd868bf844de814ef83b1107e`,
> `KERNEL_ABI=4`, containing `unkernel#2` guest fixes, `unkernel#3` `kw9p` +
> 9P-root initramfs, `unkernel#4` busybox-static pin, and universal UP/SMP
> `unkernel.wasm` + `kwvk-naga.wasm`), keeping `vendor/unkernel/wland/`
> (`wland#1`) untouched. Flipped `isNinePRootEnabled()`
> (`sdk/lib/linux/internal/ninep-boot-plan.ts`) **ON by default** for both
> engines (`unkernel` Debian and `nix-wasm`), while keeping explicit opt-out
> via `localStorage["yore.linux.ninepRoot"] = "0"` (or `ninepRoot: false`).
> Added per-engine root isolation inside `/Home/Library/linux`
> (`/Home/Library/linux/debian`, `/Home/Library/linux/mmu`,
> `/Home/Library/linux/nommu`) with `..` attach-root clamping in
> `ninep-root-server.ts` so switching engines never collides across aarch64,
> wasm32 fork-busybox, and wasm32 NOMMU busybox while sharing the
> `/Home/Library/linux` folder policy and per-architecture
> `/Home/Library/linux/nix/store/<arch>` caches. Fixed three live integration
> issues uncovered during browser E2E testing: raised `engine-worker-core.ts`'s
> `vm.exec` guest readiness timeout to 300 s for cold 9P distro seeding,
> added automatic interrupted-seed recovery (preserving `home/`) in
> `unkernel-service.ts`, and removed per-write `F_FULLFSYNC` barriers in
> `ninep-root-worker.ts`'s direct OPFS writer so cold seeding completes cleanly.
> Verified both engines live in Chromium (`?user=NinePDefault&saver=0&welcome=0&mocknet=1`,
> `yore.linux.ninepRoot === null`):
> - **Debian (`unkernel`):** cold seed + boot 165.5 s (166.2 s first output),
>   warm reload boot 9.3 s (10.3 s to prompt; 5.0 s / 5.6 s after round-trip),
>   bidirectional YoreFS coherence (`cache=none` on `/Home/Library/linux/debian`),
>   and both Reset keeping home (212.2 s) and Reset deleting home (133.8 s).
> - **`nix-wasm` NOMMU (`yorenix` ABI 15):** cold 9P boot 85.3 s post-installer
>   (`root=linuxroot rootfstype=9p`), warm reload boot 10.2 s (2.0 s console /
>   4.3 s first output), direct persistence in `/Home/Library/linux/nommu`, and
>   clean round-trip engine isolation with Debian.
>
> **Previously** (2026-12-15, **Linux 9P root Phase 4a — `yorenix@f2aeaf5` runtime sync, strict `ENGINE_ABI = 15`, zstd lazy `/nix/store` NAR materialization, and live ABI 15 9P E2E verification, #2562**).
> Synced `vendor/linux-wasm/runtime/boot.ts` from `codebutler/yorenix@f2aeaf5`
> (`#260` kernel boot cmdline tunings: `rcupdate.rcu_expedited=1` and
> `mitigations=off` in both `DEFAULT_CMDLINE` and `buildNinePRootCmdline()`,
> matched in `sdk/lib/linux/internal/ninep-boot-plan.ts`), and removed the
> temporary ABI 14 fallback (`MIN_SUPPORTED_IMAGE_ABI`) now that live R2
> `packages/linux/latest.json` publishes `minEngine: 15` (`5ba2841bfecbb19b...`
> MMU / `cb34d2edf2ce8fb4...` NOMMU). Vendored `fzstd@0.1.1` (`vendor/fzstd/`)
> and wired Zstandard (`zstd`/`zst`) NAR decompression into
> `sdk/lib/linux/internal/nix-store-materializer.ts` after live browser testing
> against Cachix (`nix-wasm.cachix.org`) exposed that published `.narinfo`
> entries use `Compression: zstd`. Verified `nix-wasm` NOMMU end-to-end in a
> real browser with `yore.linux.ninepRoot="1"` against the live ABI 15 R2
> channel: `linuxroot` + `nixstore` mounted over virtio-9p2000.L, `switch_root`
> landed at a shell prompt (7.2s warm boot, 1.5s console), files written inside
> Linux appeared immediately in YoreFS `/Home/Library/linux/...` and persisted
> across page reload, and five live Cachix `.nar.zst` derivations lazily
> materialized into `/Home/Library/linux/nix/store/wasm32-linux/`. Remaining
> before flipping `yore.linux.ninepRoot` on by default (Phase 4b): re-vendor
> `codebutler/unkernel` once its release build finishes, and update `yorenix`
> `yore-ninep-root.sh`'s pre-`switch_root` `yore.system` symlink check
> (`[ -e ... ] || [ -L ... ]`) so `yore.system` activates automatically on
> first 9P boot.
>
> **Previously** (2026-12-11, **Linux 9P root Phase 3b — vendored `codebutler/unkernel#3` raw 9P `MessagePort` bridge, #2562**).
> Synced `codebutler/unkernel#3` (`1111f7b27285cd063a9d8911ef4d01a690f2e975`,
> `KERNEL_ABI=4`) into `vendor/unkernel/dist/` and wired
> `sdk/platform/vendors/unkernel/engine-worker-core.ts` to use zero-copy raw
> 9P2000.L frame pass-through (`p9PortHandler(rootPort)` / `root9p` and
> `p9Exports: { nixstore: { source: p9PortHandler(nixStorePort), readOnly: true } }`)
> directly in `createKernel(...)` instead of double-serializing through `Fs`.
> The 9P vsock port 564 listener now registers **before** `kernel.boot()` runs
> `/init`, omits the ext4 data disk when `ninepRoot` is enabled, preserves the
> read-only `distro` image for first-boot seeding, and closes both raw port
> handlers cleanly on early boot error or shutdown while leaving the default
> EROFS + data-disk path 100% untouched. Both upstream 9P-root implementations
> (`codebutler/yorenix#266` and `codebutler/unkernel#3`) and their `pc`
> runtime integrations have now landed; **only publishing the rebuilt Linux and
> Debian channel images** (carrying the `rootfstype=9p` / `yore.root=9p`
> initramfs) **and flipping `yore.linux.ninepRoot` on by default** (after
> end-to-end browser verification) remains on `#2562`.
>
> **Previously** (2026-12-11, **Debian Wayland data-control for focusless `wl-copy`/`wl-paste`, #2616**).
> Vendored `codebutler/wland#1` (`5c41d44c5a57235659bc678e18296ccf07d6d331`) into
> `vendor/unkernel/wland/`: `wland.wasm` now advertises
> `ext_data_control_manager_v1` (v1) and `zwlr_data_control_manager_v1` (v2)
> wire-compatibly with the published Debian `wlandr` relay, so `wl-copy` and
> `wl-paste` work inside the guest for both text and non-text MIME types without
> mapping a helper window or requiring a focused surface. `wland-host.ts`
> propagates `SelectionEvent.dataControl` to `unkernel-wayland.ts`, which keeps
> the Yore desktop clipboard write policy intact: data-control selections mirror
> to the Yore desktop clipboard only while a Linux window or Terminal session is
> active (`WaylandWindowHost.isLinuxSessionActive`), blocking background guest
> writes while non-Linux apps are active.
>
> **Previously** (2026-12-10, **Linux 9P root Phase 2 worker-to-worker wiring + lazy `/nix/store` NAR materialization, #2562**).
> Wired the Linux kernel services and worker directly to the Phase 1 worker-side
> 9P2000.L root server (`ninep-root-worker.ts`) and added lazy `/nix/store` NAR
> materialization into `appDataFolder("linux")/nix/store` (`/Home/Library/linux/nix/store`):
> - **Direct worker-to-worker `MessageChannel` 9P transport & dual mounts:**
>   `sdk/platform/ninep-protocol.ts` (re-exported by `sdk/lib/linux/internal/ninep-protocol.ts`),
>   `sdk/platform/ninep-port-protocol.ts`,
>   `sdk/platform/vendors/unkernel/ninep-port-fs.ts`, and
>   `sdk/lib/linux/internal/{ninep-root-server,ninep-root-protocol,ninep-root-worker-runtime,ninep-root-client,ninep-root-session}.ts`
>   transfer dedicated `MessagePort`s straight into `ninep-root-worker.ts` (zero
>   main-thread hops for 9P frames) with separate per-mount connections:
>   `linuxroot` (`aname: "/"`, `cache=none`, RW — coherent `/` and `/home` so edits
>   from Yore/Text are immediately visible) and `nixstore`
>   (`aname: "/nix/store/<arch>"`, `cache=loose`, RO — per-architecture layout so
>   `aarch64-linux` and `wasm32-linux` derivations coexist cleanly).
> - **Lazy `/nix/store` NAR materializer:**
>   `sdk/lib/linux/internal/nix-store-materializer.ts` populates
>   `/Home/Library/linux/nix/store/<arch>/<drv>` (or flat `/nix/store/<drv>`) on
>   first 9P `Twalk`/read directly inside `ninep-root-worker.ts` from a standard
>   Nix binary cache (`<hash>.narinfo` + `nar/...`), verifying `StorePath`,
>   optional Ed25519 narinfo signatures, `FileSize`/`FileHash`, `NarSize`/`NarHash`
>   (SHA-256 in nix-base32, hex, or SRI), and strict `nix-archive-1` framing before
>   atomically renaming a staging directory into place, coalescing concurrent
>   first reads, and caching hits in OPFS across reloads.
> - **Boot plan, cmdline, reset, and safety gate:**
>   `sdk/lib/linux/internal/ninep-boot-plan.ts`,
>   `sdk/platform/vendors/unkernel/{protocol,client,engine-worker-core}.ts`,
>   `sdk/lib/linux/internal/unkernel-service.ts`, and `sdk/lib/linux.ts` add
>   `rootfstype=9p` + `yore.switch_root=1` cmdline/mount wiring and
>   reset-by-deleting-`/Home/Library/linux` (`deleteHome: true` wipes the folder;
>   `deleteHome: false` preserves `home/`). **Gated off by default** behind
>   `localStorage["yore.linux.ninepRoot"]="1"` (or `ninepRoot: { enabled: true }`)
>   because both currently published external images (`packages/linux/latest.json`
>   schema 3 / ABI 14 and `packages/linux-debian/latest.json` ABI 4) do not yet
>   include a `rootfstype=9p` + `switch_root` initramfs. Legacy disk-image and
>   state-disk code therefore stays intact until external image cutover:
>   - `codebutler/yorenix`: expose virtio-9p tags `linuxroot` + `nixstore` in the
>     engine/kernel transport, add `rootfstype=9p` + `switch_root` support to
>     `initramfs.cpio.gz` (mounting `/tmp`, `/run`, `/dev`, `/proc`, `/sys` as
>     tmpfs/devtmpfs/proc/sysfs), and republish the `linux` channel.
>   - `codebutler/unkernel`: teach `rdinit=/init` to honor `yore.root=9p` +
>     `yore.switch_root=1` over vsock 9P (mounting `linuxroot` at `/newroot` and
>     `nixstore` at `/newroot/nix/store` before `switch_root`, without requiring
>     `debian.erofs` + `dataDisk`) and republish `linux-debian`.
>   Once a rebuilt external image passes end-to-end browser boot, reload, Filer/Text
>   edit visibility, and benchmark verification, flip the default on and remove
>   the legacy disk-image and state-disk code.
>
> **Previously** (2026-12-10, **Linux 9P root Phase 1 foundation + measurement harness, #2562**).
> Added the YoreFS and worker-side 9P2000.L foundation for serving the Linux
> guest root directly from `/Home/Library/linux` without deleting the existing
> disk image or state-disk boot path yet (Phase 2 owns initramfs/`switch_root`
> cutover and removal of the legacy image):
> `sdk/system/files/internal/linux-posix.ts` stores full POSIX metadata (`uid`,
> `gid`, `mode` with SUID/SGID/sticky, nanosecond `atime`/`mtime`/`ctime`, raw
> symlink targets, shared-inode hard links with `nlink`, FIFO/socket/char/block
> device nodes with Linux `rdev`, and binary `xattrs`) while keeping Filer-safe
> `"file"`/`"folder"`/`"alias"` record types;
> `sdk/system/files/internal/folder-policy.ts` (`sdk/system/files/policy.ts`)
> enforces the `/Home/Library/linux` folder policy (no version capture unless
> explicitly opted in, no folder-sync or YoreLink/neighbor sharing, no external
> search walk in Filer Find, no Desktop/Recents side effects, hard delete on
> guest `unlink` while Filer deletion still moves to Trash) plus case-sensitive
> NUL-free entry validation in `user-fs-core.ts`;
> `sdk/lib/linux/internal/{ninep-protocol,posix-locks,linux-root-fs,ninep-root-server,ninep-root-protocol,ninep-root-worker-runtime,ninep-root-worker,ninep-root-client}.ts`
> implement a worker-native 9P2000.L root server directly over OPFS `ByteTree` +
> `MirroredMetaStore` (supporting `Tlink`, `Tmknod`, `Txattrwalk`/`Txattrcreate`,
> `Tlock`/`Tgetlock`, `Tfsync`, atomic `Trenameat`, `O_TMPFILE`, unlinked open
> inodes, and per-path `cache=loose` vs `cache=none` coherence); and
> `scripts/bench-linux-9p-root.ts` benchmarks worker-direct vs legacy VFS-proxy
> 9P workloads.
>
> **Previously** (2026-12-10, **Wayland non-text clipboard MIME types, #2715 item 4**).
> Both Wayland bridges (Greenfield/`nix-wasm` and `wland`/`unkernel`) now carry
> non-text and rich clipboard MIME types (`image/png`, `image/jpeg`, `image/webp`,
> `image/gif`, `image/bmp`, `image/svg+xml`, `text/html`, `text/uri-list`)
> alongside `text/plain` in both directions via `sdk/platform/vendors/wayland/clipboard.ts`,
> `HostSelectionDataSource` / `createGreenfieldSelectionBridge` (replacing Greenfield's
> text-only `navigator.clipboard` shim), `wland-host.ts`, `unkernel-wayland.ts`,
> `wayland-window-host.ts`, and `ClipboardHost`'s `readData`/`writeData`/`writeRich`
> seams, preserving focus gating, magic-byte/encoding validation, and byte/timeout caps.
>
> **Previously** (2026-12-09, **Debian host-side review follow-ups, #2619**).
> Addressed all in-repo host-side follow-ups from #2619: per-engine service
> instance caching and live mid-switch state; package-scoped `usesPackage` so
> removing "Linux (Debian)" does not quit Linux while `nix-wasm` runs; offline
> missing-piece & malformed-pointer fallback to `nix-wasm`, updated fallback
> copy ("until Linux quits") with duplicate failure toast suppression,
> persisted `pendingReset` marker, shared `vendor/unkernel/abi.ts` &
> `dataDiskStore` IDB naming, non-empty `hasDebianImagePieces`, mid-session
> image-fetch host notices, and main-thread JSPI probe for cold resets;
> testable `engine-worker-core.ts` with `parseCmdline`, clean PTY bookkeeping,
> `messageerror` handlers, and bounded/coalesced vsock queueing; `/mnt/yore`
> modes (`0644`/`0755`/`0777`), `setattr`, relative `readlink` targets,
> interleaved read/append writer reuse, and live `list()` sizes; Wayland
> compositor occlusion, cursor-update ticks (replacing the 4 Hz timer), real
> fullscreen, chrome-adjusted resize drags, unmap/remap position restoration,
> wheel `value120`, and popup clamping/focus fixes; GPU `due` preservation;
> and menu/window-frame accessibility, 3rd-level submenu placement, and
> tooltip z-order/dismissal. Out-of-repo guest-layer fork items remain on #2619.
>
> **Previously** (2026-12-09, **Unkernel Wayland attention & focus host wiring, #2709**).
> `sdk/platform/vendors/unkernel/wayland-protocol.ts`, `wland-host.ts`, and
> `sdk/lib/linux/internal/unkernel-wayland.ts` now wire `host.setAttention` and
> `focus-request` to match Greenfield (`compositor.ts:1108-1117`): pre-open
> attention queues until mount (and drops on unmap/destroy), tray popup menus
> ignore attention, and focus, pointer press, close, destroy, and shutdown clear
> active attention cleanly. End-to-end guest-triggered attention on Debian still
> waits on upstream `codebutler/wland` emitting `attention`/`focus` events.
> Legacy XID `'I'`/`'R'`/`'B'` frames in `sdk/lib/linux/internal/guest-tray.ts`
> remain live because both `nix-wasm` (`userspace/x11-tray-bridge.c`) and Debian
> (`codebutler/unkernel` `guest/yore/x11-tray-bridge.c`) still emit them.
>
> **Previously** (2026-12-07, **Debian SMP, zero-readback GPU compositing, Wayland resize & key fallback**).
> The Debian engine now boots with SMP (`guestCpuCount()` in `guest-memory.ts`: up to 4 vCPUs on
> desktops, 2 on touch or ≤2 GiB devices, falling back to 1 when cross-origin isolation or shared
> memory is unavailable). In `wland-host.ts` / `wland-display.ts`, virgl GPU commits stay
> GPU-resident on per-layer `OffscreenCanvas` backings via `drawImage` (eliminating synchronous
> `getImageData` readbacks and alpha round-trips on the kernel worker), and in-place `wl_shm`
> buffers use zero-copy `buffers.view`. `unkernel-wayland.ts` now wires `onContentResize` via
> `applyWaylandBodySize` / `shellResizedBody` (matching the nix-wasm compositor) and `wland-host.ts`
> tracks `acked` configures, so programmatic `setGeometry`, maximize, snap, and tile configure the
> guest instead of CSS-stretching it and fixed-size clients snap back to 1:1. Keyboard events with
> an empty `KeyboardEvent.code` (CDP, soft keyboards) fall back to `KeyboardEvent.key` with
> synthetic Shift handling.
>
> **Previously** (2026-12-06, **the Debian image is sid**). The published
> `linux-debian` image is Debian unstable at the 2026-11-23 snapshot, built by our
> unkernel fork (`KW_DEBIAN_SUITE=sid`, branch `yore/debian-sid`) and mirrored with
> `linux-debian-mirror.yml`'s `repo: codebutler/unkernel`. A changed image resets
> the guest system and keeps home, as for any image update.
>
> **Previously** (2026-12-05, **Debian Wayland GL clients render on the host GPU**).
> The kernel worker's wland host resolves the relay's virtgpu buffers through the
> unkernel GPU renderer (`GpuRenderer.image()`), so wland offers clients
> `zwp_linux_dmabuf_v1` and Mesa's Wayland platform picks virgl (WebGL2) instead of
> llvmpipe. A GPU buffer's commit is read back in the worker into the same per-surface
> pixel layers wl_shm uses. Verified with GTK 4 (GNOME's devkit viewer) and `eglinfo`.
> A missing or invalid engine preference defaults to Debian. The Debian preference boots
> unkernel with a persistent changes disk. Explicit MMU and NOMMU choices use nix-wasm.
> The Linux tray reads Debian's live `/usr/share/applications` and launches the selected
> command in a detached login shell as the boot user. The shell loads the guest image's
> display environment from `/etc/profile` and the `/etc/profile.d` scripts it sources.
> The first five seconds of a detached app launch are monitored for a nonzero exit.
> Linux reports the exit status and up to 1 KiB of trailing stderr.
> For Debian, the kernel worker listens on vsock port 1023 for the image's wland relay.
> It keeps shared-memory damage for each surface and draws changed regions onto a worker-owned
> window or popup canvas. Subsurfaces follow their client's stacking order. GTK's own headerbar
> replaces the desktop frame when decoration negotiation or the window geometry indicates CSD.
> Guest frame callbacks follow desktop presentation and wait while their toplevel is hidden.
> A display startup failure is reported separately so terminal sessions can still boot.
> X11 clients use the same path. The relay starts its bundled satellite on demand.
> Install the Debian `xwayland` package and start a new login shell to pick up its display.
> A fresh offline image needs cached packages to install Xwayland. Installed X11 apps
> can run offline from the changes disk. The Debian relay supplies guest-relative
> popup positions. An X11 tray icon's right-click arms a five-second hint, as
> Greenfield's next-tray-popup anchor does for nix-wasm: the next compact toplevel
> opens without a desktop frame or task button just above the click, and one opened
> while the pointer is in that menu opens beside it as its submenu.
>
> The Debian kw layer installs `yorectl`. On boots with `yore.user` or `yore.host`,
> it sets the uid-1000 account and hostname before login. Runlevel 2 starts reverse 9P
> and the session-bus tray agent. The X11 bridge requires a live local display socket.
> A system reset clears the distro overlay before mount and retains its `home` directory.
> The layer replaces the container image's `docker-clean` apt hooks, which deleted
> `.deb` files a concurrent install was still downloading. The hourly apt list
> refresh first runs a minute after boot.
> The X11 tray bridge reads each icon window at its own size, centered in the slot.
> It clicks icons where the X server actually placed them and parks the guest pointer
> away from the tray. When a Wayland surface is unmapped (wland reports role none),
> its desktop window or popup closes until the surface has content again.
> The kernel's 9p metatimeout refresh sets netfs's zero_point to the server's size
> when a file changed on the host. Before, bytes a host file gained past the size the
> guest had cached (all of a file first seen empty) read back as zeros.
> `localStorage["yore.linux.unkernelDebug"]="1"` turns on the Debian engine's trace,
> one `[linux-unkernel-<area>]` prefix per area: `boot`, `vsock` (connect and close
> per port), `net` (NIC attach and link changes), `wayland` (surface open, destroy,
> bind, visibility), `sound` (formats and stops), `sync` (guest sync results), `disk`
> (changes-disk flushes) and `fs` (each `/mnt/yore` request and its answer). The older
> `yore.linux.fsDebug` still turns on the `fs` area alone. Worker-side areas
> (`boot`, `wayland`, `sound`, `sync`, `disk`) log in the engine worker's console.
> See **Debian on unkernel** in the Component reference for the rest of the engine.
> The fork commit and bundle checksums are recorded in [SOURCE.md](../vendor/unkernel/SOURCE.md).
>
> 2026-11-29. Browser GPU producers can transfer ImageBitmap
> fds through the Wayland wire bridge. See [External GPU buffers](#external-gpu-buffers).
>
> 2026-11-29. Browser Wayland surfaces now bind their window canvas to
> the Greenfield worker. It draws from the guest shm bitmap and repaints damaged
> rectangles for consecutive unscaled frames. Browser Skia receives worker canvas
> commits. Native CanvasKit uses its readable RGBA backing. Enable
> `yore.linux.wlPixelDebug` in localStorage to log shell payload sizes and worker draw timing.
>
> 2026-10-18 (**native MMU boot handoff, ticket #1908**).
> The MMU guest previously blocked init while exporting more than 50 MiB of
> boot files through software-MMU 9P. For a pinned baseline or matching durable
> mirror, the host hides the export directory only during startup and reveals
> it at the shell prompt; future guest generation changes can still export.
> On first activation, the host commits the pinned image's boot blobs after the
> state-disk frame, then marks the installation ready. An explicit rollback
> keeps the directory visible so the guest can select its older system profile.
> The memory mode choice uses the desktop storage host, so native profiles
> retain an MMU selection across launches. Setting the storage key
> `yore.linux.kernelDebug` to `1` forwards engine log lines as `[linux-kernel]`
> on browser and native hosts. It helps locate a silent guest boot after the
> worker starts. First-boot copy progress counts only the selected memory mode's
> retained files, so an earlier NOMMU export does not appear as MMU progress
> and console chunks cannot replace a complete guest status line with fragments.
> The VFS uses the shared live-writer registry, allowing the
> progress toast to show an active 9P copy before it closes and persists.
>
> **2026-10-18 — guest desktop integration draft PRs.**
> [pc #1900](https://github.com/codebutler/yore/pull/1900) implements the host
> tray, menu, notification, activation, and taskbar-attention paths.
> [yorenix #250](https://github.com/codebutler/yorenix/pull/250) adds a guest
> D-Bus session bus, SNI watcher and menu projection, desktop notification
> service, and X11/Wayland attention forwarding. The XEmbed manager is still a
> fallback while the upstream proxy evaluation remains open. The host checks
> and native guest service tests pass; all four guest image variants evaluate
> in Nix. The actual guest image build, browser and native end-to-end tests,
> and upstream proxy decision are release gates. The published Linux channel
> does not yet contain this work.
> XChat 2.8.8's fresh-profile default is `gui_tray = 1`, and its GTK frontend
> initializes the tray plugin at startup. A saved profile may disable it.
> See the [full integration plan](./linux-guest-tray-attention-plan.md) for the
> remaining gates. Polari is a stretch goal after the platform features ship.
>
> **2026-10-16 — guest cursors and the clipboard.**
> Guest cursors now show on every renderer and host: Greenfield's cursor (a
> picture with a hotspot, or a name) leaves the worker as a value and the
> window host applies it to the surface (`Canvas.cursorImage` / `cursor`);
> the native desktop realizes cursors through SDL (`sdk/platform/native/
> cursor/sdl.ts`). Copy and paste between guest apps and the desktop works
> in both directions over virtio-wl pipes (nix-wasm#249, vendored in
> `runtime/virtio/wl-device.js`): a paste into the guest writes the guest's
> `wl_data_offer.receive` pipe (`pipeWrite`/`pipeClose`); a copy out of it
> hands the guest a host pipe (`{ pipe: n }` in a push-in fd) whose bytes
> come back as `onPipeData`/`onPipeClose`. The Greenfield worker's
> `navigator.clipboard` is text-only and answered by the desktop's clipboard
> (`readSystemClipboard`, falling back to the desktop's last copy where the
> browser refuses), read when a Linux window is activated. Either way the
> clipboard crosses only while a Linux window is the active desktop window
> (Greenfield itself reads at start-up and accepts a selection from any
> client), and the host writes only into guest pipes it knows are open (a
> closed pipe's id is reused by the guest). Verified with
> gnome-calculator: a desktop copy pastes into its entry, and Select All +
> Copy there lands on the desktop clipboard. Only text crosses (no images).
>
> **2026-10-16** (**Greenfield in a worker; GUI apps on native**).
> Greenfield no longer runs on the page's thread. Its session lives in a
> module worker (`sdk/platform/vendors/wayland/greenfield-{worker,session}.ts`)
> behind a message protocol of plain values (`greenfield-protocol.ts`); the
> shell half (`compositor.ts`) keeps the desktop windows and receives each
> surface's picture as RGBA pixels. The worker gets the slice of a page
> Greenfield touches (`greenfield-page.ts`): stand-in canvases (real
> OffscreenCanvases in a browser, CanvasKit's on native, which also supplies
> `createImageBitmap` and `ImageData`), a body that measures as the desktop,
> and a GL for its never-presented driver scene that accepts every call and
> draws nothing, so guest frames are no longer uploaded to a hidden GPU
> texture. Guest shm fds are views over the kernel's shared memory and are
> read in place by the worker. With that, GUI apps run on the native desktop
> as in the browser (galculator: clicks, keys, menus, resize). A press now
> sends its position before the button, so a tap with no motion before it
> (touch, pen, a synthesized click) lands where it is. Guest windows sit on
> renderer-neutral `WaylandWindow` / `WaylandPopupView` values
> (`contract.ts`, realized by `sdk/lib/linux/internal/wayland-window-host.ts`),
> so they run on browser Skia too. The state-disk journal store is a host
> binding (`sdk/platform/disk-journal-host.ts`: IndexedDB in the browser,
> files under the profile in `scripts/native/disk-journal.ts`). Gaps (cursors
> and the clipboard since fixed, above): its web:// app launcher
> (iframes) is gone with the page; the two dev smokes that drove it were
> deleted. Trace: `localStorage["yore.linux.wlDebug"]="1"` adds every command
> the worker gets and every push to the guest (`[linux-wl] worker …`).
>
> **2026-10-14** (**X server died when a dialog closed**).
> Dismissing XChat's "running IRC as root" dialog killed XChat and every
> other X client: sommelier -X destroys an unmapped X window's
> `xdg_toplevel`/`xdg_surface` but keeps its `wl_surface`, and Greenfield's
> seat (which watched only the wl_surface) still held the dead toplevel as
> keyboard focus. Activating the next window "deactivated" it through the
> destroyed resources, whose ids sommelier had already reused, and
> sommelier aborted on `invalid object (13), type (wl_compositor), message
> enter(o)` (read it in the guest's `/var/log/sommelier-x.log`; inittab
> respawns X ~5 s later). Fixed in codebutler/greenfield #13, along with
> the August Xwayland patches that had only been hand-applied to the bundle;
> `vendor/greenfield/greenfield.mjs` is now a clean rebuild of the fork
> (`vendor/greenfield/SOURCE.md`). New instrument:
> `localStorage["yore.linux.wlTrace"]="1"` keeps the last 600 wire messages
> each way per guest client in `globalThis.__wlTrace`, labeled with the
> server's class for each object id.
>
> **Last updated:** 2026-09-15 (**activation commit dropped the preseeded `base`**).
> First boot of a schema-3 image pins `state.base` and rematerializes the
> ext2 under later CBHD dirties. After the guest exported its boot mirror,
> `prepareBootMirrorState` rewrote `state.json` without `base`. The next
> cold boot replayed only those dirties onto zeros: `/init` mounted a
> holey ext4, saw no `/.yore-linux-installed`, mkfs'd vdb ("first boot /
> reset"), then failed `seed squashfs missing` because schema-3 has no
> `/dev/vda`. Activation now keeps `base`; a second-boot repair re-pins
> it when the current image still has a matching baseline. If this
> session already persisted the mkfs wipe, Reset Linux and reboot.

> **Last updated:** 2026-09-14 (**`/init` hang was a VFS Proxy + toast lie**).
> After `Run /init as init process` the guest was silent and the toast said
> `Copied 7 MB. [wayland] host idle-wake armed…`. That 7 MB is a leftover
> kernel export from an earlier attempt; the Wayland line is host engine
> chatter, not guest progress. `/init` (nix-wasm `bootstrap.nix`) mounts
> YoreFS over 9P before it prints `yore:`. A `Proxy` around the VFS module
> namespace — added so first-boot copy progress could see 9P writes — is a
> likely hang on that first mount (`Reflect.get` + module namespace). The
> engine again gets the real VFS; live writer sizes stay on
> `globalThis.__yoreLiveWriters`. Host `[wayland]`/`[vsock]`/`[snd]` lines
> are ignored, and leftover bytes without a `yore:` line read as
> "Starting userspace…". Flip `localStorage["yore.linux.initDebug"]="1"`
> for `[linux-init]` guest/export lines.

> **Last updated:** 2026-09-14 (**first-boot copy uses live 9P writer size**).
> The toast could sit on `7 MB / 50 MB` for the whole initramfs copy:
> 9P `openWrite({ deferPersistence: true })` only flushes on close, so
> `vfs.stat()` kept the just-closed kernel size while the second file grew
> only in memory. `stat()` now reports the in-flight writer length.
> Flip `localStorage["yore.linux.bootExportDebug"]="1"` for
> `[linux-boot-export]` lines (written/expected/files/liveWrites).

> **Last updated:** 2026-09-14 (**first-boot toast reports real export bytes**).
> The post-kernel "Installing Linux… several minutes" toast was an
> indeterminate wait for the guest to finish first activation and copy
> `vmlinux.wasm` + `initramfs` over 9P. The host now stats those growing
> export files (no body reads) and shows `Copying boot files… N MB / M MB`
> once bytes appear. Before that, the toast shows the last guest/kernel
> line so the wait does not look frozen.

> **Last updated:** 2026-09-14 (**preseeded boot without a squashfs URL**).
> Schema-3 `installedVariants` images have no `base.squashfs` member: the
> system is already on the ext2 state disk. `bootNixSystem` used to treat a
> missing squashfs as "fetch `base.squashfs` from `baseUrl`", then called
> `new URL(..., null)` in bytes-mode and failed the toast with
> `Invalid base URL`. Omitted squashfs now stays omitted; the nix-cache URL
> is unchanged.

> **Last updated:** 2026-08-23 (**visible and faster first-install commit**).
> Starting Linux now owns a sticky progress toast from image preparation through
> install, durable state-disk save, and readiness; the save phase reports actual
> committed bytes. An incomplete first install no longer queues periodic disk
> snapshots behind its final commit: it retains dirties in the shared image and
> performs one ordered final snapshot after the guest exports its boot manifest.
> The external journal compresses and commits bounded groups of up to eight 4 MiB
> chunks per IndexedDB transaction, reducing transaction round-trips without
> weakening the disk-before-metadata durability rule. Production acceptance
> records per-boot timings and requires the progress toast to be visible.

> **Last updated:** 2026-08-23 (**preseeded installed-system delivery**).
> Current clients prefer channel schema 3 `installedVariants`: deterministic
> ext2 state-disk baselines containing the initial `/nix` generation. pc
> streams the compressed sparse baseline directly into the shared state disk,
> using a module worker with determinate toast progress, then replays and
> persists only later CBHD sector writes. This removes the
> browser's per-install SquashFS expansion and full-disk recompression. Each
> installation pins its exact immutable base; legacy installed journals remain
> zero-based, and old pc clients keep using the schema-2 SquashFS variants.
>
> **Last updated:** 2026-08-16 (**bounded persistence-journal storage**).
> Initial seed-copy dirties stay in the shared state image until the guest has
> exported a valid installed boot mirror; they are then captured as one durable
> CBHD frame instead of a cumulative 30-second append series. Generic VFS
> append records store only their `blobs[]` parts (not a duplicate composite
> `blob`), and `close()` no longer re-saves mutations that were already durable.
> The 9P server keeps an `openWrite()` stream on each sequentially written fid,
> so guest `cp` no longer reads and rewrites the entire growing host file on
> every packet. The bootloader writes each retained generation's blobs once in
> blocks sized above virtio-9P's 500 KiB transport ceiling;
> `boot/current/manifest.json` is a committed pointer to those numbered blobs,
> not a second binary copy. This keeps first-install IndexedDB usage near the
> logical journal size, makes boot-mirror export linear instead of quadratic,
> and removes both duplicate storage and duplicate synchronous transfers.
>
> **Last updated:** 2026-08-16 (**browser-safe cold installs**). Linux image
> SHA-256 verification runs in the existing module worker, keeping the desktop
> responsive while checking the 500+ MiB ISO. Fresh persistent state disks are
> 1.75 GiB: Chromium rejects the former 2 GiB `SharedArrayBuffer` before guest
> boot, while 1.75 GiB retains roughly 1 GiB of writable space after the current
> seed. Incomplete first-boot records with the old capacity are repaired on
> retry; installed disks are never shrunk.
>
> **Last updated:** 2026-08-16 (**real Nix system generations and recovery
> rollback**). Installed profiles now use the standard
> `system -> system-N-link -> /nix/store/...` layout (with automatic migration
> from older direct links). Guest `yore-system switch` and `rollback` advance
> the profile, activate it, and atomically export retained numbered boot
> artifacts. The tray's **Roll Back Linux…** action selects the newest older
> mode/ABI-compatible generation; the next boot uses its kernel/initramfs and
> synchronizes the installed userspace profile to the same generation.
>
> **Last updated:** 2026-08-16 (**installed Linux persistence refreshed on
> current MMU/NOMMU host support**). Yore now attaches a sparse 1.75 GiB RW state
> disk, journals incremental CBHD saves through VFS append writes, flushes on
> autosave/pagehide/Shut Down, and provides cross-tab locking, quota guardrails,
> and Reset Linux. The guest installs `/nix` to that disk once and later mounts
> it directly. Boot mirrors are reused only for the memory mode that produced
> them, so switching MMU ↔ NOMMU cannot cross-boot the wrong kernel.
>
> **Last updated:** 2026-08-13 (**kernel worker parse error**). The #896
> squash left `<<<<<<< HEAD` conflict markers in
> `vendor/linux-wasm/runtime/kernel-worker.ts`. The worker is a module; those
> tokens are a SyntaxError, so it dies during load — before the in-worker
> `fatal` reporter registers — and `kernel-host.js` only sees
> `[object Event] @ ?:0:0`. Strip the markers. Mechanical gate:
> `sdk/lib/linux/internal/vendor-engine-clean.test.ts`.
>
> **Last updated:** 2026-08-13 (**rootless next X toplevel maps**). XChat's
> GTK warning → Network List → Connect used to die after the first window
> in rootless only (nested Xwayland is one root surface). Two compositor
> bugs, both generic, neither an app special-case: (1) `get_xdg_surface`
> `postError(invalidSurfaceState)` when a pixmap was already attached —
> that disconnected the one Wayland client that is the entire X server;
> (2) after skipping the error, `XdgToplevel.onCommit` still only called
> `ensureAdded()` on a null commit, so `surfaceCreated` never fired and
> the next yore-window never mounted. Both now warn-and-continue / map
> whenever `!added`.
>
> **Last updated:** 2026-08-13 (**standing X server**). Xwayland 24.1 defaults
> to `-terminate` (~1s after the last X client disconnects). Combined with
> sommelier `-X` server-only mode (no session-leader client holding the
> display), Ctrl-C of a foreground `xeyes` killed `:1`; the next `xeyes` in
> the same shell got "X connection to :1 broken" then "Can't open display";
> a new Terminal tab worked because inittab `sleep 5` + respawn had brought
> X back. nix-wasm patch `0005-xwayland-noreset` passes `-noreset`. Host
> compositor must not `closeClient` Xwayland when one yore-window's ×
> safety net fires — that client is shared by every X window.
>
> **Last updated:** 2026-08-13 (**guest image owns DISPLAY / MIT-SHM flags**).
> Host-typed `export DISPLAY=:1` into login consoles is **forbidden**
> (`.claude/rules/linux.md`). `DISPLAY=:1`, `GDK_USE_XSHM=0`, and
> `QT_X11_NO_MITSHM=1` belong in nix-wasm `userspace/system.nix`
> (`environment.variables` + `/etc/profile`). A stale published ISO is a
> republish, not a keystroke. SSD remains the default for silent X11 clients,
> but a GTK3 headerbar app that *draws* CSD (window-geometry shadow insets, or
> xdg-decoration `client`) no longer gets a second yore-pc frame.
>
> **Last updated:** 2026-08-13 (**CSD detection**). SSD remains the default
> for silent X11 clients, but a GTK3 headerbar app that *draws* CSD
> (window-geometry shadow insets, or xdg-decoration `client`) no longer gets
> a second yore-pc frame. (A same-day follow-up *seeded* `DISPLAY` into login
> consoles from the host — that is forbidden; see the entry above.)
>
> **Last updated:** 2026-08-12 (**SSD default for silent Wayland/X11 clients**).
> Guest toplevels get pc's yore-window titlebar/frame unless they negotiated
> xdg-decoration `client` mode (GTK3 headerbar CSD). The previous default
> treated "never bound the protocol" as CSD, so every Xwayland window
> (XChat, xeyes) mapped `noTitlebar` — a compositor with no decorations.
> Policy lives in `js/linux/wl-map-policy.ts` (`clientDrawsDecorations`).
>
> **Last updated:** 2026-08-12 (**XChat → Buzz IRC**). Headed verification:
> guest `udhcpc` leases `10.0.2.100`, `irc.buzz.internal` resolves to the
> gateway, and `DISPLAY=:1 xchat --url=irc://10.0.2.1:6667/#yore` registers
> as nick `root` on `pc-buzz-irc`, joins `#yore`, and shows the host (Eric)
> in the nicklist. Linux help documents the URL; Settings → Network mentions
> XChat next to irssi/mIRC. No compositor/app-specific hacks — the guest is
> a TCP client on the existing Buzz proxy.
>
> **Last updated:** 2026-07-12 (**/Linux — the running guest's filesystem
> mounted into pc, reverse 9P over vsock; issue #472**). The mirror image of
> the host→guest `/mnt/yore` mount: pc is now also a 9P2000.L **client**
> (`sdk/system/files/internal/backends/guest-9p.ts` — the vendored codec used client-direction,
> with component-wise symlink-splice resolution for the Nix tree), fed by a
> guest connection accepted on vsock port **1025** (`sdk/lib/linux/internal/guest-fs.ts`,
> the /Ctl reverse-connection trick) and mounted at **/Linux** as a removable
> volume for exactly the connection's lifetime. The Linux tray menu grew an
> **Applications** submenu that reads the guest system profile's
> `share/applications/*.desktop` off that mount LIVE on every open (a
> `nix-env -iA` install appears on the next open) and groups entries into
> classic GNOME/KDE category subfolders (`sdk/lib/linux/internal/desktop-entries.ts`,
> `Categories=` mapping). Filer/Text/Quick Look get the whole guest FS for
> free. **Pends the guest half**: a small read-only 9P file server (`ninepd`)
> started from inittab that connects OUT to port 1025 — nix-wasm work (split
> a nix-wasm ticket; it must not descend into `/mnt/yore`, or the host↔guest
> mounts recurse into each other). Host side fully verified headless: bun
> tests loop the client against the vendored ninep server, and
> `scripts/e2e/guest-fs-shot.mjs` drives the real mount + Filer + tray menu
> in the browser with a simulated guest.
>
> **Last updated:** 2026-07-11 (**dlopen works in browsers — canonical dynSlot
> thunks + SAB-safe decode re-vendored**, nix-wasm@3ce6d50). Two engine bugs the
> Node smokes could never see killed every in-browser `dlopen`/`dlsym`
> (gtk3-demo exit 132 on prod): browsers reject SAB-backed views in
> `TextDecoder.decode()` while the loader parsed straight out of shared kernel
> memory (nix-wasm#137), and `functionAddress` installed dlsym'd never-address-
> taken exports RAW while fpcast'd callers call_indirect with the canonical
> (i64×128)->i64 convention (nix-wasm#139 — runtime-generated canonical thunks,
> the twin of FuncCastEmulation's build-time elem rewrite). Both verified on a
> local BROWSER guest-boot rig (nix-wasm demo/web + headless Chromium): pre-fix
> reproduces the exact prod crashes; post-fix gtk3-demo renders its full UI.
> The synced files are byte-identical to the rig-validated tree. Host-JS only —
> ENGINE_ABI unchanged, no image republish. CI follow-up: nix-wasm#138 (browser
> boot+dlopen smoke).
>
> **Last updated:** 2026-07-10 (**vendored the ABI-10 engine's missing modules**).
> The #448 engine sync shipped a `kernel-worker.js` that imports `./asyncify.js`
> (the #129 fork seam) and `./softmmu-pass.js` (the #128 MMU instrumentation) —
> but nix-wasm's `sync-to-pc.sh` copies a hardcoded file list that predated both,
> so neither was vendored. The kernel worker's module graph 404'd and the worker
> died before ANY code ran — a detail-less `[object Event]` at `worker.onerror`
> (too early even for the #134 in-worker fatal reporter). This, not the ABI
> mismatch, was the "kernel worker error" seen on the pr-426 preview and prod.
> Both files are now vendored (from the same nix-wasm@50edd3b engine); the sync
> script gains the missing files + an import-graph completeness check upstream.
>
> **Last updated:** 2026-07-10 (**ABI match is now exact + graceful boot-failure
> surfacing**). The guest image and the vendored engine must share the EXACT SAME
> ABI — every `ENGINE_ABI` bump is an incompatible guest↔engine change, so there is
> no forward/backward compat. `ensureLinuxImage` (`sdk/system/packages/internal/linux-channel.ts`)
> now guards BOTH directions: image ABI **>** engine → `EngineTooOldError` ("reload
> pc"); image ABI **<** engine → the new `ImageTooOldError` ("the Linux image is out
> of date — rebuild it"). The image's ABI is persisted in the channel sidecar so an
> offline reboot re-checks it. This is exactly what the pr-426 fallout needed: an
> ABI-10 engine paired with the still-published minEngine-7 image sailed past the
> old one-directional guard, then the kernel worker died with an opaque
> `[object Event]`. Relatedly, `kernel-service.js` now watches the engine's `onLog`
> for `[worker error]` and rejects the boot with a real message (shown in the
> Terminal tab) instead of hanging forever on a dead worker. Re-vendored the engine
> from **nix-wasm@50edd3b, `ENGINE_ABI` 9→10** (the #125 MMU-native `fork()` epic),
> which also carries the source-side fix for the opaque `[object Event]`: the worker
> now posts its real uncaught error (message + stack) to the host as a `fatal`
> message (browser-only; the Node smoke harness's `self` shim has no
> `addEventListener`). ⚠️ **Gated (ABI rule):** deploy this to pc, then dispatch
> nix-wasm's `publish-linux-channel` workflow to republish the `linux` image at
> minEngine 10 — exact-match means the interim shows "image out of date", not a crash.
>
> _Earlier, 2026-06-26:_ (**terminal resize wired**, nix-wasm#83 follow-up —
> the guest tty now honours window-size changes). A single-port virtio-console has
> no control vq, so resize rides the stock driver's `VIRTIO_CONSOLE_F_SIZE` config
> space + a **config-change interrupt** the `virtio_wasm` transport gained: a second
> per-console irq (`VW_CONSOLE_CONFIG_IRQ_BASE + idx`, 24..31) that the host raises
> on a winsize change → kernel `virtio_config_changed()` → `hvc_resize()` → SIGWINCH.
> The host console device (`vendor/linux-wasm/runtime/virtio/console-device.ts`) now
> offers `F_SIZE` and serves cols/rows (crossing the worker/main inversion via a
> per-device word in the shared-queues SAB). Re-vendored the engine from
> nix-wasm@7270130, **`ENGINE_ABI` 6→7**. pc itself is **unchanged**: the resize path
> (Terminal xterm FitAddon → `session.resize` → `console(vtermno).resize()` →
> `console_resize`) was already wired — it was simply hitting the host-side no-op,
> which now propagates. ⚠️ **Gated (same ABI rule):** deploy this engine to pc, THEN
> republish the `master` linux channel at minEngine 7; channel-first would break
> already-loaded ABI-6 engines (they'd correctly show "reload YoreOS").
> _Earlier, 2026-06-26: **console → stock virtio-console, 8 single-port
> devices**, nix-wasm#83 — the bespoke `hvc_wasm` console backend is **retired**;
> the guest's consoles (hvc0..hvc7) now ride the stock mainline virtio-console
> driver via **8 single-port** host devices
> (`vendor/linux-wasm/runtime/virtio/console-device.ts`), completing the "everything
> is a stock virtio device" set (fs→9p, /Ctl→vsock, console→virtio-console).
> **Single-port, not multiport:** a multiport device adds its ports asynchronously
> via a control vq, which races init to death on the single-CPU wasm boot, so each
> of the 8 featureless devices takes the synchronous probe path and registers its
> hvc line before PID 1 opens /dev/console. Re-vendored the engine from
> nix-wasm@137fe37, **`ENGINE_ABI` 5→6**. pc itself is **unchanged**: the
> `console(vtermno)` handle shape (write/onData/resize/reset + `consoleCount`) and
> the `HVC_CONSOLES` export are preserved, so `kernel-service.js` / the Terminal app
> / the wayland control console bind the new path without edits. Terminal **resize
> is deferred** — single-port resize needs `VIRTIO_CONSOLE_F_SIZE` + a transport
> config-change interrupt the wasm transport lacks, so `console(vtermno).resize()`
> is a host-side no-op for now. ⚠️ **Gated:** must NOT republish the `master` linux
> channel (minEngine 6) until this engine is deployed to pc, else pc correctly shows
> "reload YoreOS" (same ABI-ordering rule as the vsock + 9p migrations)._
> _Earlier, 2026-06-26: **/Ctl → vsock migration complete** (nix-wasm#60 Phase 2) —
> the bespoke 9P `aname` `/Ctl` mount is **retired**; the desktop-control bridge now
> rides **AF_VSOCK** exclusively (`sdk/lib/emulator/internal/guest-ctl (protocol.js + vsock.js)`), with the guest driving it
> via the `pcctl` agent (`pcctl open calc` / `notify` / `clipget` / `clipset`, shipped
> in the nix-wasm channel image). Deleted: `js/linux/ctl-mount.js`,
> `js/vfs/backends/ctl-device.js`, and their tests. (ABI 5 also carried nix-wasm#85's
> virtwl keymap-FILL keyboard protocol.)_
> _Earlier, 2026-06-26: **#10 engine adoption** (pc#325) — re-vendored the JS engine
> from nix-wasm@07f16bd, **`ENGINE_ABI` 1→4**: the bespoke `trans_cb` 9P transport
> retired in favour of **stock virtio-9p** (nix-wasm #59), and **virtio-console**
> (#65) + **virtio-vsock** (#66) host devices added._
> ⚠️ The `trans_cb` / `ring.js` / `host-call.js` / `transport.js` descriptions in
> **Component reference → JS 9P stack** and the **data-flow diagram** below are now
> **SUPERSEDED** by the virtio transport (the 9P payload is unchanged; only the
> carrier moved to `virtio/ninep-device.js`) — see nix-wasm
> `docs/2026-06-25-virtio-9p-migration.md`; a full reconcile of those sections is
> pending. Likewise the **`hvc_wasm` / `__hvc_resize` / `patches/0003-hvc-wasm-winsize`**
> descriptions (§13.1, Component reference, the kernel-patch list) are **SUPERSEDED**
> by the stock virtio-console (nix-wasm#83): `console(vtermno)` now drives the 8
> single-port `console-device.js` host devices. Terminal **resize is not yet wired**
> on this path — single-port virtio-console resize needs `VIRTIO_CONSOLE_F_SIZE` +
> a transport config-change interrupt the wasm transport lacks, so the retired
> hvc_wasm winsize poll has no replacement yet and `resize()` is a no-op.
> _Earlier, 2026-06-20: re-vendored `store.json` from nix-wasm@27fdd56
> so the interactive `/bin/sh` ash has busybox lineedit — tab completion,
> arrow-key editing, history, reverse-search — which the prior store closure was
> built without; see `vendor/linux-wasm/SOURCE.md` `<!-- store-sync -->`._
> Earlier, 2026-06-18: the JS runtime engine extracted to nix-wasm's
> `runtime/` package and vendored into pc at `vendor/linux-wasm/runtime/`; pc's
> own `sdk/lib/linux/internal/` is now thin glue — `kernel-service.js` only (the /Ctl protocol + vsock binding are hoisted to `sdk/lib/emulator/internal/guest-ctl/`).
> The linux-wasm build moved to the separate
> [`yorenix`](https://github.com/codebutler/yorenix) repo; the in-tree
> `build.sh` + `patches/` and the `linux-wasm-*` rebuild workflows were removed,
> and pc now only vendors the built artifacts. Provenance/rebuild docs above
> updated to point at nix-wasm.)
> _Earlier (2026-06-14, **#141**): the guest boots a Nix-built userspace._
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
> (nix-wasm `runtime/node/smoke.mjs`): `/proc/1/exe` →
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
> (`vendor/linux-wasm/runtime/nix-cache.ts`, an HTTP proxy — `baseUrl + relpath` per file, lazy)
> serves a real Nix binary cache; `pc-init` mounts it at `/nix-cache` and points
> `nix.conf` `substituters` at it, so in-guest `nix-store --realise` /
> `nix copy --from file:///nix-cache` pulls a prebuilt wasm32 package over 9P with
> **no build** (verified in nix-wasm). The host-side producer
> (a wasm32-linux-musl Nix stdenv + package set) is in progress — see #141. ·
> **Tool-load progress indicator:** the first exec of a big tool (nix.wasm 16MB,
> clang.wasm 57MB) shows a tray/toast `<progress>` while it downloads + compiles
> (`nix-closure-store.js` reports lazy-blob fetch bytes → `kernel-service.js`
> activity → `apps/linux/index.ts` → `notifyProgress`); cached execs are instant and show
> nothing. · **Nix is wired into the Terminal app + made
> fast.** Open the Linux app, run `nix build` — no setup. The **entire in-guest
> toolchain — `nix`, `clang`, `wasm-ld`, `cc`, `make` — is part of the Nix system
> closure** (`store.json`), on PATH via the system profile like any other package;
> there is **no `/opt/bin` side-mount of loose binaries** anymore. The large tool
> binaries live in `store-content/<sha256>` and `nix-closure-store.js` fetches them
> **lazily** on first exec (a session that never compiles never downloads
> clang/wasm-ld), reporting bytes → `kernel-service.js` activity → the same toast.
> **`make`** is pdpmake (`nix build .#make-wasm`; BusyBox 1.36.1 has no make
> applet); it runs recipes via `system()`→`posix_spawn`→`clone(CLONE_VFORK)` (the
> only spawn mode the wasm kernel supports) and recipes use `$()` (the hush
> command-sub fix). The **C toolchain** is `clang` + `wasm-ld` (`nix build
> .#guest-clang`, LLVM-21 cross-compiled to the guest's own wasm32-linux-musl ABI)
> with a `cc` wrapper (`.#guest-cc`) over a musl+builtins sysroot (`.#cc-sysroot`,
> referenced by store path — no cpio unpack). **Nix builds a C program from source
> in-guest** — a derivation's builder runs `cc -O2 -o $out/bin/prog x.c`, the
> output registers in the store and runs. This is the ticket's core goal — "build
> packages from source" — for compiled C. Perf: bumped 9P `msize`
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
> CLONE_VM|CLONE_VFORK)` **vfork** path (nix-wasm `patches/busybox/`); musl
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
> committed scripts in the nix-wasm repo (`build-sysroot.sh` for the 16-lib
> wasm32 dep sysroot + `build-nix-wasm.sh` — clone+patch Nix 2.34.7 → clang-21
> -O2 → direct-link 290 objects → strip; link verified to reproduce the committed
> 16 MB binary). Recipe + reproducible port patch: nix-wasm `README.md`.) · (**#139 Gate 0.2** — root-caused the in-guest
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
> from a token-less session; nix-wasm `runtime/node/smoke.mjs` verifies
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
> panics) · #129 closeout: CI kernel-rebuild escape hatch docs. · **landed:** the #74 V2 vertical slice
> (PRs #96–#103, on `main`) + the §13.1 app — multi-tty + /Ctl desktop control
> (#105) + **TIOCSWINSZ** resize (stacked) + the **#108/#118 "Aiee" panic fully
> fixed** (kernel `patches/0004` forces single-CPU; `patches/0005` 16K stacks)
> + **Phase C done** (a non-BusyBox program, built from C via the
> `wasm32-linux-musl` recipe, runs from the 9P VFS) + **Phase E/N1 done** —
> multi-mount 9P (per-connection `cid` from `trans_cb` through the ring to a
> per-connection server) + a read-only content-addressed `/nix` store; a program
> runs from `/nix/store` over 9P (concurrent with `/mnt/yore`), verified headless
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

**Engine selection and reset.** The Linux tray's **Engine** submenu offers Debian
(aarch64), nix-wasm (MMU) and nix-wasm (NOMMU). Debian is the default engine. It uses a persistent
changes disk and supports `apt update` and `apt install`. It requires WebAssembly
JSPI (Chrome 137+, Firefox 153+, Safari 27+). **Use nix-wasm** saves NOMMU and
retries the boot. **Reset Linux…** restores the selected engine and preserves
home unless **Also delete my home folder** is checked. The nix-wasm reset
covers both memory modes. GL Wayland clients (#2555), Vulkan and SMP remain
phase 2 work.

V2 of the terminal effort: a **real Linux kernel** running inside pc, on the
*same* VFS and the *same* terminal app as V1 (#73, the WASI/uutils shell, which
ships as-is). The kernel is [linux-wasm](https://joelseverin.github.io/linux-wasm/)
— Linux compiled to WebAssembly as an *architecture port* (not emulation), so
real `fork`/`exec`/`clone` exist and the WASI fork/exec wall V1 engineers around
simply isn't there. The shipped guest uses the checked software-MMU + COW
process model and real-fork BusyBox+musl binaries; each task runs in its own Web
Worker over the shared physical `WebAssembly.Memory`. The Linux tray menu can
instead select the supported NOMMU guest; the next boot resolves the
`variants.nommu` channel entry and retains its image independently.

Yore's VFS is mounted into Linux at `/mnt/yore` over **9P** (the in-kernel `v9fs`
client, answered by a JS 9P2000.L server backed by `vfs.*`), so real Linux tools
read/write the *same files* Filer and the V1 terminal see.

**The whole thing is a PoC** — performance and process isolation are explicitly
out of scope (per #74).

## Status at a glance

Phases A–E are from issue #74. ✅ done · 🟡 partial · ⬜ not started.

| Phase | Goal | State | Notes |
|---|---|---|---|
| **A** | Boot Linux in a window | ✅ | Boots to `~ #` in a Terminal window via `LinuxSession`; reuses the V1 terminal app. The Engine submenu selects the separately installed software-MMU + COW/real-fork image for the next boot. A mode-specific sparse RW state disk persists each installed `/nix` store without ever cross-booting MMU userspace under NOMMU (or vice versa); MMU retains the legacy `state.json`/`disks/vdb` paths and NOMMU uses `state-nommu.json`/`disks/vdb-nommu`. The host journals incremental sector saves and only reuses a generation boot mirror when its recorded mode matches. Standard Nix `system-N-link` generations retain their own boot artifacts, and **Roll Back Linux…** selects an older mode/ABI-compatible kernel plus userspace profile for the next boot. §13.1 **singleton kernel service + tray + multi-tty** + **TIOCSWINSZ** resize done: one kernel, one hvc console per window, survives-close, New Terminal / Shut Down, and the guest tty tracks the window size. Each console boots a **getty → login (autologin root) chain that records the session in `/var/run/utmp`** (musl patched with a file-backed utmpx — `patches/musl/`), so `wall` broadcasts across terminals and `who`/`w`/`users`/`last` report real sessions (nix-wasm `runtime/`). Runs strictly single-CPU (`maxcpus=1` + kernel `patches/0004` pins user tasks to the boot CPU) with **16K kernel stacks + stack-end canary** (`patches/0005`), which **fully fixes the #108/#118 "Aiee" panic** — the residual was a 4K kernel shadow-stack overflow; 8 concurrently-hammering terminals now survive (nix-wasm `runtime/` stress test). |
| **B** | Mount VFS over 9P | ✅ | `ls /mnt/yore` shows YoreFS's real mount tree; reads + **writes** verified end-to-end — `echo … > /mnt/yore/Home/x` (create), `>` (O_TRUNC overwrite), and `>>` (append) all round-trip to the real IndexedDB VFS (nix-wasm `runtime/node/smoke.mjs`). Full codec→server→transport→ring→host-call + kernel `trans_cb`. |
| **C** | Host-instantiated `exec` (`cb_exec`) | ✅ | Done. `fs/binfmt_wasm.c` + the host bridge instantiate *any* PIC-wasm (dylink.0); the 9P server reports VFS files executable. Verified **end-to-end with a non-BusyBox program** — `cbhello`, built from C via the `wasm32-linux-musl` recipe (`cbhello/build.sh` in nix-wasm) and exec'd from the 9P VFS (nix-wasm `runtime/`). The reusable build recipe seeds Phase E's stdenv. |
| **D** | Desktop control files (open/clipboard/notify) | ✅ | Wired into the live app (PR #105): the Linux app injects desktop seams and `boot.js` mounts `/Ctl` over 9P (`js/linux/ctl-mount.js`). `echo calc > /mnt/yore/Ctl/open` launches a Yore app, `cat /mnt/yore/Ctl/clipboard` reads YoreOS clipboard, `echo … > /mnt/yore/Ctl/notify` posts a toast (`sdk/system/notify.ts`). **pc#325** adds a second `/Ctl` transport over **AF_VSOCK** (`sdk/lib/emulator/internal/guest-ctl (protocol.js + vsock.js)`, nix-wasm#10 option 3) behind a flag (`createKernelService({ vsockCtl })` / `window.__linuxVsockCtl`) — same seams, length-prefixed framing on `CTL_PORT`; the 9P mount stays the default until the vsock path is proven, then it's retired. |
| **E** | Nix ladder (N0→N4) | 🟡 → **#139** | **N0 ✅ N1 ✅** — a read-only content-addressed `/nix` store mounts beside `/mnt/yore` (multi-mount 9P by per-connection `cid`) and a program runs from its store path (nix-wasm `runtime/`). **N2 gates ✅** (nix-wasm `runtime/`): pthreads (musl clone-varargs fix) + POSIX file locking on ramfs/9P (`CONFIG_FILE_LOCKING` + `Tlock`) — both needed by Nix (sqlite store DB + clang). **The Nix port proper is #139** — port real Nix (C++) to run in-guest on `wasm32-linux-musl` and build packages from source; the first gate is a C++ toolchain (`libc++` + `clang`) running in-guest. (Do **not** reimplement Nix's internals in JS — that detour was reverted; see the header note.) |

**Dependency:** #72 (cross-origin isolation → `SharedArrayBuffer`) — satisfied
(dev-server sends COOP/COEP; GitHub Pages gets it via `coi-serviceworker.js`).

## Architecture — the request path

One `ls /mnt/yore/Home` from inside Linux traverses the whole stack. Nothing is
stubbed:

```
BusyBox  ls
  → v9fs                              (in-kernel 9P client, stock)
  → trans_yore.request()               vendor/linux-wasm/patches/0001-9p-trans_yore.patch
  → wasm_driver_9p_request()         host import (the only line of C we add to 9P)
  → vendor/linux-wasm/runtime/ninep/host-call.js   copies the frame out of kernel memory,
                                                    drives the ring, blocks the task-worker
  → vendor/linux-wasm/runtime/ninep/ring.js         SAB ABI: doorbell + N request/reply slots
  → vendor/linux-wasm/runtime/ninep/transport.js    run(): Atomics.waitAsync loop on MAIN thread
  → vendor/linux-wasm/runtime/ninep/server.ts       9P2000.L decode → one vfs.* call → encode
  → sdk/system/files/internal/*                         the real IndexedDB-backed VFS
```

The **key inversion**: the 9P server runs on the **main thread** (via
`transport.run()`'s non-blocking `Atomics.waitAsync` loop), because the real
`sdk/system/files` is `window`-bound and can't run in a Worker. It's the kernel's
**task-workers** that block (on the ring's reply word via `Atomics.wait`), never
the UI thread. 9P **tags** multiplex concurrent tasks; **qids are interned from
VFS inodes** so they're stable across rename.

## Component reference

### JS 9P stack — `vendor/linux-wasm/runtime/ninep/`
| File | Role |
|---|---|
| `protocol.js` | Schema-driven 9P2000.L wire codec (encode/decode). Pure, dependency-free — no standalone JS 9P lib exists, so we wrote one. |
| `server.js` | `createNinePServer({ vfs })` (or `{ exports: { "/": vfs, nix: storeVfs } }`) — one handler per message → a plain `vfs.*` call; inode→qid interning; honors `O_TRUNC` on `Tlopen`. **Multi-connection** (Phase E/N1): `handle(bytes, cid)` keys per-connection state (negotiated msize + fid namespace) by a connection id, and `Tattach` selects a backend by `aname` — so several guest mounts (`/mnt/yore`, `/nix`) share one `trans_cb` ring without colliding fids or clobbering msize. `cid` defaults to 0 (single mount = today's behavior). Byte-range locks (`Tlock`/`Tgetlock`) always grant / report no conflict — v9fs arbitrates locks locally first, so with one client per export that's correct (sqlite needs this; v9fs emulates `flock` as a whole-file POSIX lock). No app-specific special-casing. |
| `mem-vfs.js` | In-memory implementation of the async typed-record VFS API, so the request path runs headless under `bun test`. |
| `ring.js` | The SAB ABI both sides pin: a doorbell + N request/reply slots; the client frees a slot only after reading its reply. Each request slot also carries a `cid` word (connection id = which guest mount) so the server can isolate per-mount state (Phase E/N1). |
| `transport.js` | The 9P-server loop. `serviceOnce()` drains slots and dispatches `server.handle(bytes, cid)` (cid read from the slot); `run()` sleeps on the doorbell via `Atomics.waitAsync`. |
| `host-call.js` | `wasm_driver_9p_request(cid, …)` — the import the kernel calls. Copies the frame out of kernel memory, drives `ring.clientRequest(frame, cid)` (blocking the task-worker), copies the reply back (grow-safe). `cid` is the per-mount id `trans_cb` assigns. |
| `nix-store.js` | `createNixStore(packages)` — a read-only, content-addressed store VFS for `/nix` (Phase E/N1). Hashes each package's contents (SHA-256 → Nix base32) into a `<hash>-<name>-<ver>` store-path dir; mutations reject EROFS. Built on an in-memory `MemVfs` tree. Registered as `boot.js`'s `nix` 9P export (`opts.nixStore`) and **verified e2e** (nix-wasm `runtime/node/smoke.mjs`: mount at `/nix`, run `cbhello` from its store path, concurrent with `/mnt/yore`). The `pc-init` boot-time `/nix` mount is the remaining polish; OPFS persistence is an N2.5 concern, once substitution writes store paths. |

### Desktop bridge — `sdk/lib/emulator/internal/guest-ctl (protocol.js + vsock.js)` (over AF_VSOCK)
The `/Ctl` desktop-control bridge (launch app / clipboard / notify) rides
**AF_VSOCK** — a standard host↔guest socket on the virtio-vsock device (nix-wasm
#66) — as its **sole transport** (nix-wasm#60 Phase 2). `serveCtlVsock(device,
seams)` listens on `CTL_PORT` (1024) and binds each guest connection to a tiny
length-prefixed protocol (`<VERB> <len>\n` + payload; OPEN/NOTIFY/CLIPGET/CLIPSET)
that runs the injected desktop seams — `openApp`, `openEntry`, the
`sdk/system/clipboard.ts` mirror, the `sdk/system/notify.ts` toast. The guest drives it with the
**`pcctl`** agent (built in nix-wasm, in the channel image): `pcctl open calc`,
`pcctl clipget`, etc.

> **Retired (nix-wasm#60 Phase 2):** the bespoke 9P `aname` `/Ctl` mount — the
> synthetic `ctl-device.js` backend + `ctl-mount.js` (`withCtlDevice`) composite,
> driven by `echo … > /mnt/yore/Ctl/open` — is gone, replaced by the vsock path
> above (mirroring how `trans_cb` was retired only after virtio-9p booted).

### Boot + session — `sdk/lib/linux/internal/` (thin glue) and `vendor/linux-wasm/runtime/` (engine)

> **As of 2026-06-18**, the JS engine (boot orchestrator, 9P stack, nix-store/cache
> wiring, kernel host/worker) lives in `vendor/linux-wasm/runtime/`, synced from
> the [yorenix](https://github.com/codebutler/yorenix) repo's `runtime/` package
> via `nix-wasm/runtime/sync-to-pc.sh`. pc does **not** build this JS. A one-line
> bytes-mode squashfs guard in `boot-nix-system.js` is pending the next
> `sync-to-pc.sh` (see `vendor/linux-wasm/SOURCE.md`). Yore's own glue is only
> the files below.

| File | Role |
|---|---|
| `sdk/lib/linux.ts` | Thin boot orchestrator for the Yore app. Resolves the selected MMU/NOMMU image, acquires the Linux state lock, materializes that mode's sparse installed disk, chooses only a mode-compatible boot mirror, then calls `bootNixSystem({ stateDisk, vfs, vsock })` from the vendored engine. It reports preparation/install/durable-save/readiness progress to the Linux app, including first-boot export byte counts and the last guest/kernel line while waiting for that copy. It journals incremental saves on dirty/autosave/pagehide/Shut Down once an installed boot mirror exists; first-install seed dirties remain in the live image and become one frame after activation, avoiding a queued 30-second snapshot series and cumulative IndexedDB amplification. It wires `serveCtlVsock` plus `serveGuestFs`, holds the singleton kernel service + tray, and publishes `openConsole()`. |
| `sdk/lib/linux/internal/linux-store.ts` | Host-side installed-system store under `/Home/Library/Linux`: independent MMU/NOMMU state metadata and append-only concatenated-CBHD state-disk journals, mode-tagged boot-mirror metadata, reset, and test-injectable VFS I/O. `guestBootExportProgress` stats growing `boot/current` / `generation-N` payloads without reading their bodies. MMU keeps the original `state.json` + `disks/vdb` paths and NOMMU uses `state-nommu.json` + `disks/vdb-nommu`. External journal records are gzip-compressed in 4 MiB pieces and durably committed in bounded batches of up to eight, with byte progress reported after each transaction. `boot/current/manifest.json` resolves to the matching retained `generation-N` blobs, so cold boot and rollback do not duplicate the kernel/initramfs. Journal replay is in-place on the browser-safe 1.75 GiB `SharedArrayBuffer`, avoiding a second full disk copy; incomplete first boots recorded with the former 2 GiB capacity are repaired without shrinking installed disks. |
| `sdk/lib/linux/internal/guest-identity.ts` | Derives Unix usernames and hostnames from Yore screen and computer names. Usernames that collide with Debian trixie base users or groups fall back to `user`. |
| `sdk/lib/linux/internal/mode.ts` | Persists the Debian, MMU, or NOMMU preference under `yore.linux.mode` and defaults to Debian. The tray selector shuts down a running guest before changing modes. |
| `sdk/system/packages/internal/linux-channel.ts` | Reads the backward-compatible channel pointer. MMU accepts the legacy top-level entry and keeps `linux.iso`; NOMMU requires `variants.nommu` and uses `linux-nommu.iso`. Separate sidecars preserve both modes for offline boot. |
| `sdk/lib/linux/internal/guest-fs.ts` | The **/Linux mount lifecycle** (issue #472): listens on vsock port **1025** for the guest's `ninepd` (read-only 9P server, nix-wasm) dialing OUT; on connect runs the 9P client handshake and mounts `sdk/system/files/internal/backends/guest-9p.ts` at `/Linux` (removable). Drop/eject/shutdown unmounts; a reconnect replaces the mount. Bun-tested with a fake device looped to the vendored ninep server. |
| `sdk/lib/linux/internal/guest-tray.ts` | Listens on vsock port **1026** for the guest XEmbed tray manager, mirrors its 24×24 RGBA icons into Yore's app-owned tray, returns left/right clicks with screen coordinates, and removes icons when the connection or kernel ends. The counterpart is on the isolated nix-wasm `feat/x11-tray-bridge-main` branch; no published channel includes it yet. |
| `sdk/system/files/internal/backends/guest-9p.ts` | pc as 9P2000.L **client** — the vendored wire codec used client-direction over a generic stream conn (frame reassembly, tags/fids, chunked walk/read/readdir, symlink-splice resolution for the Nix tree) + the read-only VFS backend (`guest9p:` ids). Pure leaf; bun tests loop it against the vendored ninep server + MemVfs. |
| `vendor/linux-wasm/runtime/ninep/server.ts` | pc as 9P2000.L **server** for `/mnt/yore`. Sequential guest writes use one VFS `openWrite()` stream per fid and close it on `Tclunk`, avoiding whole-file read/modify/write amplification for boot artifacts and other large files; seek/random writes retain the compatible fallback. Synced from nix-wasm. |
| `vendor/linux-wasm/runtime/boot.ts` | Creates the host 9P exports at stock Linux virtio-9P's exact 500 KiB `msize` ceiling, avoiding a misleading oversized negotiation that the guest would clamp. Synced from nix-wasm. |
| `sdk/lib/linux/internal/desktop-entries.ts` | Pure freedesktop `.desktop` parsing (bun-tested leaf): `parseDesktopEntry` / `execToCommand` (field-code stripping) / `collectApplications` / `menuCategoryFor` + `groupApplications` (`Categories=` → classic GNOME/KDE menu folders). The tray menu reads the live mount at `/Linux/usr/share/applications` for Debian and `/Linux/run/current-system/sw/share/applications` for nix-wasm. |
| `sdk/lib/emulator/internal/guest-ctl (protocol.js + vsock.js)` | pc's `/Ctl` desktop-control bridge over AF_VSOCK — `serveCtlVsock(device, seams)` runs the open/clipboard/notify seams over the guest's vsock stream (the guest agent is `yorectl` in the Debian image, `pcctl` in nix-wasm images and Machines guests). Owned by pc (not by the engine). |

### Debian on unkernel — `sdk/lib/linux/internal/unkernel-*.ts` and `sdk/platform/vendors/unkernel/`

The default engine. One module worker runs the kernel, the Wayland decoder and
compositor (`wland-display.ts`), virgl and the image cache; the page gets
finished canvases. Both engines sit behind one `LinuxKernelService`
(`service.ts`), so the app asks the service (`applicationsDir()`, `rollback`)
instead of checking which engine runs.

| File | Role |
|---|---|
| `sdk/lib/linux/internal/unkernel-service.ts` | The Debian `LinuxKernelService`. Takes the cross-tab lock, resolves the image, derives the guest user and host name (`guest-identity.ts`), attaches the NIC when the virtual network is on, starts sound, Wayland, `/mnt/yore` (and the GPU when `yore.linux.glScanout` is set) before boot, then the vsock services (`/Ctl`, `/Linux`, tray) after it. Every attach is injectable and stops on shutdown, reset, worker death and a failed boot. A new image version boots with `yore.reset=system` once and keeps the home folder; older image pieces are pruned after the guest is ready, without holding boot. |
| `sdk/lib/linux/internal/guest-memory.ts` | Guest RAM and vCPU sizing: 2048 MiB / up to 4 vCPUs on desktops, 1024 MiB on touch devices or at 4 GiB of `navigator.deviceMemory`, 512 MiB at 2 GiB or less, and up to 2 vCPUs on touch or ≤2 GiB devices. The guest has no swap; unkernel falls back to 1 vCPU if `SharedArrayBuffer` / COOP+COEP is unavailable. |
| `sdk/lib/linux/internal/unkernel-wayland.ts` | The page side of the guest's Wayland windows: mounts toplevels and popups, forwards input (including `KeyboardEvent.key` for empty-`code` fallback), binds each surface's canvas to the worker, and reconciles shell resizes (`setGeometry`, maximize, snap, tile) via `onContentResize` + `shellResizedBody` / `applyWaylandBodySize`. Nothing runs per display frame: visibility is recomputed on window events (minimize, desktop, roll-up, show) and sent when it changes, and a display-paced surface's frame dues go to the worker, coalesced per frame. |
| `sdk/lib/linux/internal/unkernel-gpu.ts` | The GPU scanout window, behind `yore.linux.glScanout` (off by default). |
| `sdk/system/packages/internal/linux-debian-channel.ts` | Resolves `packages/linux-debian/latest.json`. A 404 is `DebianImageUnavailableError("unpublished")`, an ABI other than the kernel's is `"abi"`, and any other failure falls back to the last good pointer, else `"unreachable"`. The Linux app offers nix-wasm for the session on any of these, as it does (saved) for a browser without JSPI. `yore.linux.debianImageOrigin` reads the image from another origin, on localhost and PR previews only. |
| `sdk/platform/vendors/unkernel/engine-worker.ts`, `engine-worker-core.ts` | The engine worker: boot (with SMP `cpus`, RAM, and opt-in pre-boot `root9p` + `p9Exports` raw 9P2000.L `p9PortHandler` pass-through over vsock port 564), ptys, detached launches, sync and shutdown. |
| `sdk/platform/vendors/unkernel/wland-host.ts`, `wland-display.ts` | Decodes the guest's Wayland stream and composites each surface into its canvas. Virgl GPU surfaces (`format: "gpu"`) composite GPU-to-GPU via `drawImage` on per-layer `OffscreenCanvas` backings without `getImageData` readbacks; in-place `wl_shm` buffers use zero-copy `buffers.view`. Tracks `acked` configures so fixed-size clients reframe cleanly, and maps empty-`code` keyboard events via `domKeyToCode`. A display-paced surface paints and ticks the guest's frame callbacks when its due arrives; a commit that drew nothing still gets one page commit, so frame callbacks never starve. A surface the browser presents itself is ticked by the worker's own clock while visible. |
| `sdk/platform/vendors/unkernel/yore-fs.ts` | `/mnt/yore`: the guest's 9P view of the desktop filesystem, served on the page. |
| `sdk/platform/vendors/unkernel/vsock-bridge.ts`, `net-bridge.ts`, `sound-bridge.ts` | The vsock, network and sound ports between the worker and the page. |
| `sdk/platform/vendors/unkernel/debug.ts` | The `yore.linux.unkernelDebug` trace (see the top of this document). |

**`/Linux` shows the desktop user's view.** The Debian image's `ninepd` runs as
uid 1000, the boot user. `/Linux` therefore lists what that user can read: not
`/root`, not `/etc/shadow`. nix-wasm's `ninepd` runs as root. The Applications
menu and Filer read world-readable paths, and files written from Filer belong to
the user.

**The network device is fixed at boot.** With the virtual network off at boot the
guest has no NIC. Turning the network on later cannot add one, so Linux says
once per boot: "Restart Linux to connect it to the network."

**`/mnt/yore` and the vsock services run on the page — a measured deviation.**
The spec places "the 9P/vsock host" in the worker. The desktop filesystem and the
service seams (`/Ctl`, `/Linux`, the tray) live on the page, as they do for
nix-wasm, so `serveFsOverPort`, `serveGuestFs`, `serveCtlVsock` and
`serveGuestTray` run there and each `/mnt/yore` request makes one page round
trip. Measured 2026-12-01 (Chrome for Testing 158, macOS arm64, 10 cores, real
GPU, dpr 1, compositor on; `yore.canvas.clockDebug` on plus a page rAF-gap
tracker and a long-task observer):

| Operation (50 MiB) | Time | Worst frame gap | Long tasks |
|---|---|---|---|
| Guest `cp /mnt/yore/…` → home (written by the desktop, new to the guest; SHA-256 equal) | 0.7–1.0 s | 17–67 ms | 0 |
| Guest `cp` → `/mnt/yore/Home/Documents` + `sync` (desktop then stats the full size) | 0.8 s | 17 ms | 0 |
| Desktop reads all of `/Linux/home/<user>/big.bin` | 0.2 s | 17 ms | 0 |

The control: the same headless page, idle, shows a 67 ms worst gap (it paints at
15 fps when nothing animates). No copy produced a long task or a gap past that
floor, so serving stays on the page. Move it behind a worker-side
cache only if a measurement shows stalls.

The engine files (previously `js/linux/boot.js`, `js/linux/session.js`, and the
whole `sdk/lib/linux/internal/ninep/` tree) now live in `vendor/linux-wasm/runtime/`:

| Vendored file | Role |
|---|---|
| `vendor/linux-wasm/runtime/index.ts` | Engine entry — exports `bootNixSystem({ vfs, baseUrl })`. |
| `vendor/linux-wasm/runtime/boot.ts` | `bootLinux({ vfs, onData })` — compiles `vmlinux.wasm`, loads the initramfs, creates the ring, runs the 9P server on this thread, and spawns the kernel host with the ring wired in. Returns `{ write, onData (via opts), kill }`. |
| `vendor/linux-wasm/runtime/session.ts` | `makeConsoleSession(con, { onKill })` — adapts one `boot.js` console to the V1 `TerminalSession` seam (`{ write, onData, resize, kill, hangup }`). `kill()` detaches every `onData` subscription **before** running `onKill`. `hangup(text?)` is the server-side close. `resize()` propagates the winsize to the guest tty via the virtio-console `VIRTIO_CONSOLE_F_SIZE` config-change interrupt (nix-wasm#83 follow-up; `__hvc_resize` was retired with `hvc_wasm`). |

### The app — `apps/linux/`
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

> **JS runtime engine:** `vendor/linux-wasm/runtime/` holds the boot orchestrator,
> the JS 9P stack (`ninep/`), the nix store/cache wiring (`nix-cache.js`, etc.),
> and the kernel host/worker (`kernel-host.js`, `kernel-worker.js`). This is the
> nix-wasm repo's `runtime/` package, synced via `nix-wasm/runtime/sync-to-pc.sh`.
> pc does **not** own or hand-edit it; see `vendor/linux-wasm/SOURCE.md`.

Two committed binary artifacts pc loads as-is:
`vmlinux.wasm` (5.7 MB — Linux 7.0 wasm arch port **with `trans_cb` built in**)
and `initramfs.cpio.gz` (660 KB — BusyBox 1.36.1 + musl 1.2.5 + `pc-init`).

What pc adds on top of upstream:
- **`patches/0001-9p-trans_yore.patch`** — `net/9p/trans_yore.c`, a `p9_trans_module`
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
  trans=cb,version=9p2000.L,msize=65536,aname=/ cb /mnt/yore`, seed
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
  `sdk/platform/make-worker.ts`'s `createModuleWorker` (a Blob shim) so module workers
  survive `coi-serviceworker` on GitHub Pages.

**Pinned provenance** (tracked in the [`yorenix`](https://github.com/codebutler/yorenix) repo, which builds these artifacts and owns the JS runtime engine in its `runtime/` package):

| Component | Upstream | Pin |
|---|---|---|
| LLVM (stock + patched `wasm-ld`/libllvm MC) | `llvmPackages_21` (nixpkgs) | LLVM 21 |
| Kernel | `joelseverin/linux` (wasm arch port) | `7.0-039e5f3e` |
| musl + BusyBox | nixpkgs `wasm32-unknown-linux-musl` crossSystem (static) | — |
| Nix | `NixOS/nix` | `2.34.7` |

> BusyBox is the GitHub mirror, not `git.busybox.net` (that host's TLS cert is
> expired). GPL-2.0; `vendor/linux-wasm/LICENSE` is the kernel's COPYING.

These artifacts are **not built in this repo.** They are produced by the
separate [`yorenix`](https://github.com/codebutler/yorenix) repo, which builds
the whole `wasm32-linux-musl` NOMMU guest — kernel, userspace, the in-guest
Nix + clang toolchain — **entirely through Nix derivations** (no hand-rolled
build scripts). To regenerate an artifact, build the matching target there and
copy the output into `vendor/linux-wasm/`:

| nix-wasm target | vendored here as |
|---|---|
| `nix build .#vmlinux` | `vmlinux.wasm` |
| `nix build .#wasm-initramfs` | `initramfs.cpio.gz` |
| `nix build .#wasm-store-manifest` | `store.json` |
| `nix build .#nix-wasm` | `nix.wasm` |
| `nix build .#guest-clang` | `clang.wasm`, `wasm-ld.wasm` |

The kernel/musl/BusyBox patches that shape these binaries live in
`nix-wasm/patches/`; see `vendor/linux-wasm/SOURCE.md` for the artifact list and
provenance. (The old in-tree `build.sh` + `patches/` path and the
`linux-wasm-{toolchain,kernel,userspace,cbcpp,clang}` CI workflows were removed
once nix-wasm took over the build.)

## Testing

- **Headless `bun test`** covers the JS↔kernel contract: the 9P codec, the
  VFS-backed server, the ring + transport loop (incl. a real cross-thread futex
  round-trip in a Worker), `host-call` marshalling, and the `/Ctl` bridge protocol.
  The engine's unit tests (`ninep/*.test.js` etc.) now live in the nix-wasm repo's
  `runtime/` package; pc keeps `sdk/lib/emulator/internal/guest-ctl/protocol.test.ts` (the /Ctl-over-vsock
  framing + seam dispatch — guest→host→guest round-trip with a fake VsockConnection).
  (The retired 9P `/Ctl` tests — `ctl-bridge.test.js`, `ctl-mount.test.js`,
  `ctl-device.test.js` — were deleted with the device.)
- **Booting the kernel needs a browser** — SMP bringup deadlocks under Bun but
  works in headless **Chromium** (pc's real target). The nix-wasm repo's
  `runtime/node/smoke.mjs` boots `vmlinux.wasm`, runs `ls`/`cat` against
  `/mnt/yore`, and fails unless real files come back over 9P. The `runtime/web/`
  browser demo pages boot over a seeded `MemVfs` or the real VFS.
- **nix-wasm `runtime/node/smoke.mjs` is the cheap default loop** — one
  kernel boot (over the real `sdk/system/files`), then mount + read + write/append + `ls`
  assertions in sequence, instead of paying a 30–60s boot per test. It caught
  the multi-export regression where the 9P server's `{vfs,root}` duck-typing
  mistook the `sdk/system/files` module namespace (which exports a `vfs` aggregate) for a
  wrapper and silently served a backend without `readBlob` — every `Tread` came
  back empty (`cat: ENODATA`, appends zero-filled). Fixed in
  `ninep/server.js` `addExport` + locked by a `server.test.js` regression test.
- **Console input gotcha:** batching several command lines in one
  `__sendInput()` can drop everything after the first newline under newer
  Chromium builds — send one command per prompt.
- **Wasm-trap capture**: the nix-wasm harnesses dump the full `[pageerror]`
  stack + the browser-console tail on any trap, and `DEBUG=1` streams the
  console live — kernel-mode wasm traps (the "Aiee" class) name the faulting
  function only in the page console, never in the guest transcript.
- **Multi-tty is verified headless** (nix-wasm `runtime/`): one kernel, three
  hvc consoles, each shell is independent (a distinct marker + `tty` per console
  shows only in its own console). PR #105's desktop screenshots show two Linux
  terminals (`/dev/hvc0` + `/dev/hvc1`) on one kernel. The "Aiee, killing
  interrupt handler!" panic (#108) is **fixed for realistic use** by
  `patches/0004` (force single-CPU); a residual remains only under synthetic
  extreme concurrency — see §1.
- **utmp accounting + `wall` are verified headless** (nix-wasm `runtime/`):
  one kernel, three consoles, `who` lists the root sessions on hvc0/1/2
  (recorded by the getty→login chain through musl's file-backed utmpx), then
  `wall` on console 0 asserts the broadcast lands on consoles 1 AND 2. (The
  message goes through a file — `wall /tmp/m` — because `echo … | wall` is a
  pipe-of-a-builtin, which the NOMMU fork wall forbids.)
- **/Ctl verified** — `sdk/lib/emulator/internal/guest-ctl/protocol.test.ts` locks the framing + seam
  dispatch headless; nix-wasm's `vsock-ctl-smoke.mjs` proves the guest→host→guest
  round-trip end to end (guest `pcctl` → host listener). In the live desktop,
  `pcctl open calc` opens Calc and `pcctl notify …` pops a toast. (The 9P-era
  `echo calc > /mnt/yore/Ctl/open` ergonomics + PR #105 screenshots are historical,
  pre-vsock-migration.)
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

### Installed-system persistence (#177) — implementation and acceptance complete

The guest-side install/installed split, second virtio-blk device, standard Nix
system generations, atomic boot export, legacy-profile migration, and
generation-owned boot artifacts are in nix-wasm. The Yore host half supplies
one state disk per memory mode, appends each incremental CBHD delta without discarding
earlier sectors, waits for an in-guest filesystem `sync` before the final dirty-sector
snapshot and kernel kill, locks across tabs, enforces a quota guard,
exposes Reset Linux and Roll Back Linux, and offers both MMU and NOMMU in the Engine submenu.
Rollback filters retained generations by the selected mode and exact engine ABI,
then the guest synchronizes its installed profile to the host-selected boot
generation before activation. Pure store/journal/generation tests cover the
mechanics. The production-backed `linux-persistence-e2e.yml` release lane runs a
headed install → cold boot → switch generation → Shut Down → rollback → relaunch
chain in both memory modes, verifies that both installed disks survive repeated
mode switches, and finishes with Reset → reseed while shared home data remains.

### Debian acceptance CI & production channel verification (#2617)

The production-backed `.github/workflows/linux-debian-e2e.yml` release lane runs
`scripts/e2e/linux-debian.mjs` on `[self-hosted, linux, ARM64, lima]` with
`bunx agent-browser` + SwiftShader against `python3 dev-server.py` and the live
published Debian channel (`https://yore.computer`, with an optional
`LINUX_DEBIAN_LOCAL_MIRROR=1` / `mirror_local` loopback HTTP range mirror via
`scripts/e2e/lib/debian-image-mirror.mjs`). It covers cold boot, guest
identity, `apt-get install -y cowsay` over the uplink, reload persistence, both
Reset modes (keep/delete home), and engine-switching isolation with nix-wasm
NOMMU, uploading screenshots, `report.json`, and `run.log`. Post-publish
production checks against `https://yore.computer/packages/linux-debian/latest.json`
confirmed the Worker `PACKAGES` R2 binding, `206 Partial Content` Range reads,
CORS/preflight headers from preview origins, rclone `Content-Type` metadata, and
a cold Debian boot through `sw.js`.

### `ninepd` — the guest's read-only 9P file server (nix-wasm; lights up /Linux)
The pc half of issue #472 is fully landed and headless-verified (guest-9p
client backend, /Linux mount lifecycle on vsock 1025, the live tray-menu
launcher). What remains is the guest half, in nix-wasm: a small read-only
9P2000.L file server — single connection, `poll` loop, no child processes (like
`pcctl`); either a `u9fs` port or a ~500-line `ninepd`
(version/attach/walk/open/read/readdir/getattr/readlink/clunk) — started from
inittab, connecting OUT to host vsock port **1025** and holding the stream.
Two guest-side requirements: (1) serve `/` but do **not** descend into
`/mnt/yore` (export the rootfs only, or 9P's walk-per-component makes the
host↔guest mounts recurse into each other: `/mnt/yore/Linux/mnt/yore/…`);
(2) reconnect on drop (pc replaces the mount on a fresh dial-in). Until it
ships in a republished image, `/Linux` simply never appears and the tray
menu's Applications submenu shows its placeholder row.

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

**Verification** (nix-wasm `runtime/` — 8 consoles × 120-iteration fork loops,
full-Chromium under xvfb): baseline kernel panicked **3/3**; with `patches/0005`
(16K stacks) it survived **4/4** (plus 2/2 at 240 iterations), with
multitty/boot regressions green. `CONFIG_SCHED_STACK_END_CHECK` is now on
(pc.config + build.sh) so any future overflow BUGs loudly at the culprit task
in `schedule()` instead of silently corrupting a neighbour. Note for stress
runs: the Playwright **headless-shell** build crashes the whole tab under the
8-console fork storm — drive the **full Chromium** build headed under
`xvfb-run` (see CLAUDE.md's visual-regression notes).

> `TIOCSWINSZ` resize **landed** (`patches/0003-hvc-wasm-winsize.patch`): the hvc
> driver polls a host winsize call and `__hvc_resize`s the tty, so the guest
> tracks the window size — verified in nix-wasm PASS.

### 2. Phase C — host-instantiated `exec` — ✅ done
`fs/binfmt_wasm.c` loads any position-independent wasm with a `dylink.0` MEMINFO
section (mmaps the file via `vm_mmap`, parses meminfo) and `wasm_load_executable()`
hands the bytes to the host, which `WebAssembly.instantiate()`s the module with
the syscall imports on the task's worker. The 9P server reports VFS files
executable (`0755` in `vendor/linux-wasm/runtime/ninep/server.ts` `modeOf` — without it `MAY_EXEC`
rejects every VFS file, since chmod is a no-op), so `vm_mmap` over `trans_cb`
serves the program bytes and a program runs straight from `/mnt/yore`.

**Verified end-to-end with a non-BusyBox program** (nix-wasm `runtime/`):
`cbhello` — built from `cbhello/cbhello.c` via the `wasm32-linux-musl`, `-fPIC
-shared` (→ `dylink.0`) recipe in `cbhello/build.sh` — is seeded into the VFS and
exec'd from `/mnt/yore/Home/cbhello`, printing its message and echoing argv (exit
0). The recipe emits a module with crt1.o's `_start` + the `__wasm_syscall_N` /
`memory` / table imports the host bridge wires (the same shape as `vendor/busybox`).
(A separate test exec's a copied busybox from ramfs + VFS.)

`cbhello/build.sh` is the **seed of Phase E's `stdenv`**: the reusable recipe that
turns C into a runnable guest program. Phase E generalizes it into a package
manager (deps, a store, substitution) — no further kernel/host work needed.

### 3. Phase E — the Nix ladder

**N2 feasibility gates — both open** (nix-wasm `runtime/`): **pthreads work end-to-end** (create/join/return values/shared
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
store VFS, verified e2e in nix-wasm `runtime/`; the only follow-up is baking the
`/nix` mount into `pc-init` for a boot-time mount instead of the post-boot one the
test issues) → N2 (Nix in-guest,
offline) → N2.5 (substitute from a prebuilt, same-origin binary cache mirrored
into the VFS — the everyday install path) → N3 (in-guest source build) → N4
(optional open-web fetch). The hard novel piece is the build-time
`wasm32-linux-wasm` nixpkgs `stdenv` that *produces* the cache; users never run
the toolchain.

### Polish & smaller follow-ups
**Done** (all verified headless):
- [x] **Clipboard end-to-end** — `pcctl clipget` reads YoreOS clipboard and
  `pcctl clipset <text>` sets it, both via the real `sdk/system/clipboard.ts`
  `getClipboardText` mirror. The mirror reflects
  pc-side copies (`copyText` + selection), **not** arbitrary OS-clipboard content
  (browsers can't read it synchronously) — that bound is by design.
- [x] **Console reuse reset** — closing a window sends Ctrl-D to the freed console
  (inittab respawns a fresh getty→login→shell chain, re-registering the session
  in utmp) and drops its buffered output, so a recycled console starts clean
  (`kernel-service.js` `onKill` + `boot.js` `console().reset()`).
- [x] **Console cap** — past `HVC_CONSOLES` the app shows a clear alert instead of
  opening a dead window (`hasFreeConsole()` gate).
- [x] **Shut Down / survives-close test** — `scripts/linux-demo/survives-close.mjs`
  (Yore app-level Playwright harness): close → kernel stays (tray) → relaunch resumes → Shut Down tears down.
- [x] **`pcctl open` path mapping** — strips a `/mnt/yore` prefix (so the in-guest path
  works) and notifies on a missing target instead of silently no-op'ing.

Deferred:
- [ ] **CI kernel-boot coverage** — the headless boot tests (multitty / resize /
  writes / ctl-e2e / survives-close) need a browser; they now live in the
  nix-wasm repo's `runtime/`. With #108 (`patches/0004`) and #118
  (`patches/0005`) fixed, boots are reliable even under the 8-terminal stress
  (note: needs the full Chromium build under `xvfb-run`; the headless shell
  crashes under that load). Still manual for now.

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
- **nix-wasm `runtime/` applet-sweep** — one boot, runs every BusyBox applet in
  trivial form, asserting zero panics and logging ENOSYS / silent outliers.
  Catches what static analysis can't model (fallbacks, `/dev` expectations,
  applet wiring).

### Class 3 — wasm syscall-arity mismatch → **kernel panic** (most dangerous)

On wasm a syscall is a **typed indirect call** into the kernel's
`sys_call_table` (`arch/wasm/kernel/traps.c` `__wasm_syscall_N`). A musl call
site whose arg count ≠ the kernel's `SYSCALL_DEFINEk` arity is a
function-signature-mismatch trap **in kernel mode** → `"Aiee, killing interrupt
handler!"`. Fixed instance: musl's 3-arg `__setxid()` vs 1/2-arg `sys_set*id`
(`patches/musl/0003`). Caveat for triage: the clone/exec/exit *family* is
threaded through the host (not the plain typed table), so e.g. `fork`'s 2-arg
`SYS_clone` is **safe** despite a 5-arg `sys_clone` — confirm a static finding
with a real boot (nix-wasm `runtime/node/smoke.mjs` or the `runtime/web/` browser demo).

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
| §10 | Desktop bridge (`/Ctl` over AF_VSOCK; `pcctl` agent) |
| §11 / §11.6 | Remaining work → Phase E (Nix ladder; prebuilt cache) |
| §13 / §13.1 | The app; Remaining work → app lifecycle |
| §16 | Status at a glance (phasing) |
| §16.1 | Testing (headless) |
| §19 | `protocol.js` (9P2000.L codec) |

## External GPU buffers

A browser engine adapter can pass an ImageBitmap in the fd list of
`feedFromGuest(clientId, bytes, fds)`. The wire global is Greenfield's
`web_bitmapbuf_factory` v1. Its `create_buffer(new_id wl_buffer, fd bitmap)`
request consumes one handle. The client attaches that buffer to its real
`wl_surface`, damages it and commits normally. The fd occupies no wire
words. The adapter must transfer ownership at each worker hop and supply a
fresh snapshot for a new buffer. Ordinary shm views and pipes keep their
existing representation.

The Greenfield worker retains the current picture across mounting, deferred
Skia frame callbacks, buffer destruction and rescaling. Superseding a frame
or removing a surface drops the shell reference. Destroying the resource
or disconnecting drops the buffer reference. The last reference closes the
bitmap. The worker draws into the window's OffscreenCanvas. DOM presents
that canvas directly. Browser Skia receives the usual worker frame snapshot.
The hidden Greenfield scene still has its stub GL context. Neither renderer
needs a JavaScript pixel array for an external bitmap.

**Guest protocol design.** For a Linux fd carrying a virtio-gpu resource,
the proposed Yore guest global is `yore_external_buffer_manager_v1`,
with `create_buffer(new_id wl_buffer, fd resource)`. An engine adapter maps
the guest global to the host factory and resolves the fd against the client's
GPU device resource table when exporting the completed render. The guest fd
must name a supported single-plane color resource, with its producer fence
satisfied. Resource IDs are scoped to the device/context. The fd can be a
virtio-wl dmabuf-as-resource export. A host address or an arbitrary integer
alone is insufficient. nix-wasm's future virtio-gpu/virgl worker would
snapshot its completed color target and transfer the handle alongside that
request. unkernel's `wland_external_buffer_manager_v1` adapter could use its
existing ImageBitmap export and translate its buffer creation to the same
factory. Each adapter preserves the guest's client and wl_buffer object IDs,
ordering, release events and disconnect boundary. Guest globals, dmabuf
import, fences and Mesa drivers remain engine integration work.

**Reproduce in a fresh desktop profile** with no guest running (the test owns
the compositor's guest reply sink). Open the desktop once with
`?user=gpu-demo&saver=0&welcome=0` and again with `&renderer=skia`. Run
the following in each using the pinned agent-browser's eval. Inspect the
navy window with an orange upper-left corner, a purple lower-right corner,
and a moving green bar. Worker traces report commit-to-draw, and on Skia
commit-to-desktop-callback. The shell logs its RGBA transfer byte count.

```js
localStorage.setItem("yore.linux.wlPixelDebug", "1");
const { runGpuClient } = await import("./scripts/linux-demo/gpu-buffers.ts");
const client = await runGpuClient(120);
// After inspecting the final frame:
client.close();
```
