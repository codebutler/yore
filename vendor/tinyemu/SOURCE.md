# TinyEMU (wasm) engine — provenance (#645)

The Machines app's `tinyemu` backend (`js/apps/machines/backends/tinyemu.ts`)
runs **Fabrice Bellard's TinyEMU** — a tiny MIT-licensed system emulator (the
engine behind JSLinux) — compiled with emscripten to an ES6-module factory
(`tinyemu-riscv64.{mjs,wasm}`). It was added to benchmark a lightweight
RISC-V emulator head-to-head against the qemu-wasm riscv64 target (#640): fast
boot, tiny artifact, hackable.

**Only the RISC-V path is built.** TinyEMU also has an "x86" machine, but it is
a host-only **KVM wrapper** (`x86_cpu.c` runs guest code through the Linux KVM
API), so it cannot run in a browser. The in-browser x86 demos on bellard.org
use a *separate, unreleased* dynamic-translation x86 emulator whose source has
never been published — there is nothing vendorable there. RISC-V is the only
in-browser-viable TinyEMU target.

## Artifacts (committed here, doom/scummvm/qemu-style)

- **Engine:** `tinyemu-riscv64.{mjs,wasm}` — the riscv64 machine only. The wasm
  is **~100 KB** (contrast qemu-wasm riscv64's ~11 MB); that size gap is a core
  point of the #645 comparison.
- **Guest:** `bbl64.bin` (BBL/OpenSBI bios), `kernel-riscv64.bin` (Linux 4.15
  riscv64), `root-riscv64.bin` (4 MB ext2 buildroot rootfs, busybox userland) —
  Bellard's prebuilt JSLinux RISC-V image. Loaded lazily by URL on first boot;
  nothing is fetched until a tinyemu profile starts.

**Never hand-edit any of these** — `build.sh` rebuilds the engine and
`fetch-guest.sh` refreshes the guest, both in place.

## Upstream

- TinyEMU: <https://bellard.org/tinyemu/> — `tinyemu-2019-12-21.tar.gz`
  (sha256 `be8351f2…`, pinned in `build.sh`). **MIT** (`LICENSE`).
- Guest: `diskimage-linux-riscv-2018-09-23.tar.gz` (sha256 `808ecc1b…`, pinned
  in `fetch-guest.sh`). The Linux kernel is GPLv2 and busybox is GPLv2 —
  standard prebuilt-guest provenance (same posture as qemu's committed busybox
  guest); the corresponding sources are Bellard's published buildroot tree +
  the pinned kernel, linked from the TinyEMU page.
- Toolchain: emscripten 3.1.74.

## pc's changes (why this isn't stock JSLinux)

Two source files under `src/` replace upstream's JSLinux entry, dropped over the
pinned tree by `build.sh` (which then applies `src/virtio-9p-proxy.patch` — see
"pc's files" below):

- **`src/pcemu.c`** (replaces `jsemu.c`) — a **self-contained** entry: bios /
  kernel / rootfs are read synchronously from MEMFS (the worker preloads them
  via `FS.writeFile`) instead of streamed over HTTP with the wget/fs_net
  machinery, so there is no runtime network fetch (the no-CDN rule). The machine
  parameters are built directly in C (no `.cfg` file); only the riscv64 machine
  is compiled. Adds `pause` / `resume` / `reset` control exports the backend
  drives (`reset` tears down and rebuilds from the pristine copy-on-write block
  device → a clean boot). The block device is copy-on-write in RAM: guest writes
  never touch the committed image. Persistent disks export/import those COW
  cells via `pc_disk_dirty_count` / `pc_disk_export_dirties` /
  `pc_disk_apply_dirty` (CBHD overlay in the Machines store).
- **`src/pclib.js`** (replaces `js/lib.js`) — just the two console hooks the
  text-console machine needs (`console_write` → the worker's `pcOnConsole`,
  `console_get_size` ← the worker's `pcCols`/`pcRows`). Upstream's framebuffer /
  in-engine network / file-buffer / HTTP glue is dropped.

Compiled **without** `fs_net` / `fs_wget` / `block_net` / slirp (no runtime
HTTP asset loading) and **without** `jsemu.c`.

### Networking (DHCP)

The riscv64 machine's **virtio-net** device is enabled (`pcemu.c`'s
`net_enabled` path, wired exactly like upstream `jsemu.c`): guest→host frames go
out through `net_recv_packet` (pclib.js → the worker), host→guest frames come in
through the `pc_net_rx` export. The backend bridges those frames onto pc's
`js/vnet` virtual LAN with the **shared `v86-net-bridge.js` + `tcpip` stream**
(the same path v86/qemu use), so the guest gets a NIC on the desktop LAN.

`src/guest-init.sh` replaces Bellard's `/sbin/init` (a tiny shell script) with
one that additionally leases an address with **`udhcpc`** from the vnet
gateway's DHCP pool (#658 — each instance gets a unique lease, so concurrent
TinyEMU VMs coexist on the LAN; the old static `10.0.2.15` collided).
`src/guest-udhcpc.script` is the udhcpc event hook (`/etc/udhcpc.script` in the
image). `src/guest-pcctl.sh` is a bundled **`pcctl`** (`/usr/bin/pcctl` in the
image, #727) — desktop control (`open`/`notify`/`clipset`/`clipget`) over the
gateway's `/Ctl` listener. This kernel has no virtio-vsock, so — unlike the
qemu/v86 guests — it drives `/Ctl` over plain TCP with busybox `nc` (the
protocol is transport-neutral; `timeout` bounds the long-lived connection).
`fetch-guest.sh` writes all three into the fetched ext2 image with `debugfs`
(no loopback mount; needs `e2fsprogs`).

### pc's files — native virtio-9p (#658), TCP fallback

`src/virtio-9p-proxy.patch` (applied to `virtio.c` by `build.sh`) adds a **raw
9P passthrough mode** to TinyEMU's virtio-9p device: when `virtio_9p_init` gets
a NULL `FSDevice`, each T-message is copied whole out of the virtio queue to
the host (`fs9_pc_request` → pclib.js → the worker), and the host answers
asynchronously with a complete R-message via the `pc_9p_reply` export, which
completes the desc (`pc_9p_proxy_detach` drops in-flight replies across a
reset). The in-C 9P protocol + FSDevice layer are bypassed — the frames are
served by **pc's shared cid-multiplexed 9P/VFS server**
(`js/guest-services.ts` `getNinePServer()`, the same instance behind the TCP
`:564` export and the v86/qemu virtio-9p mounts). `pcemu.c` wires it as
`tab_fs[0]` (mount tag **`yorevfs`**) when `pc_vm_start`'s `fs_enabled` arg is
set (the profile's `pcVfs9p` flag).

The guest init mounts it at `/mnt/yore` with
`trans=virtio,version=9p2000.L,msize=32768` — **no network in the path** (works
with the LAN off). msize stays ≤ ~52 KB because the device's virtio ring is 16
descriptors with no indirect-descriptor support (upstream's in-C 9P clamps to
8192 for the same reason). If the virtio mount fails (older committed engine,
or the fs device disabled), init falls back to the old **9p-over-TCP** mount of
the gateway's `:564` export, backgrounded with retries.

## Runtime shape (what the backend relies on)

- ES6 module factory `createTinyEmu(Module)` (`-sMODULARIZE -sEXPORT_ES6
  -sEXPORT_NAME=createTinyEmu -sENVIRONMENT=worker`). The **whole module runs
  inside pc's TinyEMU Worker** — its run loop is `emscripten_async_call`
  (setTimeout), which is a worker task, so the desktop main thread is never
  touched (the workers rule). No `PROXY_TO_PTHREAD`, no emscripten-slot
  exclusivity — several instances can coexist.
- Boot: the worker `FS.writeFile`s the three guest files into `/pack/` then
  `ccall("pc_vm_start", …, [ramMB, cmdline, net, fs9p])`.
- Console is a virtio-console (`console=hvc0`) bridged to xterm.js on the main
  thread — a text terminal, not a framebuffer (that's TinyEMU's RISC-V mode).

## Performance vs qemu-wasm riscv64 (the point of #645)

Measured in-browser (warm cache, SwiftShader headless Chromium), booting each
backend's riscv64 profile through the same harness:

| | TinyEMU riscv64 | qemu-wasm riscv64 |
|---|---|---|
| Engine wasm | **97 KB** | 10.8 MB (~113× larger) |
| Guest image | 7.8 MB (bbl+kernel+ext2) | ~30 MB (Image + rootfs) |
| Boot → usable guest | **~1.1 s** (interactive shell) | ~8.9 s (first framebuffer) |

The markers differ slightly (TinyEMU is a text console, so "usable" = shell
prompt; qemu is a framebuffer, so "usable" = first painted frame) — both are
"the guest is up and interactive". TinyEMU trades qemu's full device zoo
(virtio-gpu, PCI, a broad peripheral set, snapshots, networking) for size and
boot speed: a pure interpreter with a text console and a virtio-block rootfs.

## Rebuild

```sh
vendor/tinyemu/build.sh        # engine (needs emscripten / $EMSDK)
vendor/tinyemu/fetch-guest.sh  # guest image (needs network)
```

Commit the refreshed files like any other vendored artifact.
