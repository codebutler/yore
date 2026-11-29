# A second Linux engine for Yore

**Recommend B as an opt-in engine.** Unmodified aarch64 GNU hello, CPython, foot and kmscube all ran inside Yore. The signed binary cache solves a real distribution problem. In this test a new guest reached a working shell in 0.63 s and finished its first Python command in 1.69 s, with the package closure already on localhost. The case for replacing nix-wasm is weaker. Yore already has its own process ABI, desktop control, storage and mature window integration. Switching would put those on the critical path for a feature that can ship independently.

## Reproduce

From the repo root on the spike branch, run `bun vendor/unkernel/prepare-store.mjs` with Bun, xz and zstd on PATH. The five pinned roots come from the aarch64-linux Nix multiverse index. Their union contains 189 paths and 1,193,911,816 uncompressed NAR bytes. Start `bun run dev -- --port 45219`, visit `http://localhost:45219/?user=Spike&saver=0&welcome=0&mocknet=1` and open **Linux (aarch64)**. A fresh checkout without the prepared store still boots the built-in base shell. No Debian or Alpine image is needed. The Nix store, kernel, renderer, guest relay and font all come from Yore's origin at runtime. Enabling the VM network separately allows guest network traffic.

In the terminal, run:

```sh
uname -m
hello
python3 -c 'import sys; print(sys.version); print(1)'
ls /mnt/yore
/opt/display/run foot -w 560x250 /bin/sh
```

In foot, type `hello` and press Enter. The command runs inside a Wayland client with its own Yore titlebar and taskbar entry. To stop the foreground client, focus the original console and press Ctrl-C.

For the working GL path, use a fresh guest console:

```sh
m=$(echo /nix/store/*-mesa-*-drivers)
g=$(echo /nix/store/*-mesa-22.1.4)
ln -s "$m" /run/opengl-driver
export __EGL_VENDOR_LIBRARY_FILENAMES="$m/share/glvnd/egl_vendor.d/50_mesa.json"
export LIBGL_DRIVERS_PATH="$m/lib/dri"
LD_LIBRARY_PATH="$g/lib:$m/lib" /nix/store/*-kmscube-*/bin/kmscube
```

The pinned kmscube carries a newer GBM dependency. With its default library selection it could not open `dri_gbm.so`. Selecting the GBM from the same Mesa release as the driver produced a rotating shaded cube on the virtio-gpu scanout. In contrast, glxgears had no X display, and es2gears_wayland reached EGL 1.5 then segfaulted. Xwayland, accelerated Wayland surfaces and Vulkan are unverified.

## Browser measurements

Apple M1 Pro MacBook Pro, 32 GiB RAM, Darwin 27.0.0 arm64. Repository-pinned agent-browser 0.38.2, HeadlessChrome 156, ANGLE Metal on Apple M1 Pro, cross-origin isolation enabled, local Vite, one vCPU and 384 MiB configured guest RAM. The SDK host/9p server and virgl run in an outer module worker. The SDK runs the guest in its own worker with `worker: true`. Only final pixel presentation and toolkit interaction cross to the desktop.

| Milliseconds | Fresh browser session, first guest | Quit and relaunch in same page |
| --- | ---: | ---: |
| Boot to successful guest shell command | 629 | 560 |
| First hello, command duration / elapsed since boot | 37 / 889 | 40 / 778 |
| First python3 -c 'print(1)', duration / elapsed since boot | 797 / 1,687 | 590 / 1,368 |
| Repeat hello in same guest | 4 | 5 |
| Repeat Python in same guest | 343 | 356 |

Each column is one run. Set `sessionStorage["unkernel.bench"]="1"` before opening the app to reproduce. The worker starts the clock immediately before createKernel. The shell milestone is an actual `sh -c 'exit 0'` round trip. Hello and Python run sequentially through vm.exec with successful exits. The timings exclude desktop launch, module-worker startup, package preparation and internet download. They measure a cold guest with local range reads. Wide-area cold install latency remains open.

With the cube running, the guest reported 120 frames in 2.0006 s. The spike limits scanout readback/presentation to at most 12.5 fps, so 60 guest fps is not a desktop presentation rate. With the repository's clock debug flag enabled, `yoreFrameClock.dump()` showed zero gaps of 250 ms or more. Across the latest 999 desktop frame intervals p50 and p95 were 16.67 ms and the maximum was 33.34 ms. Chromium's asynchronous page-memory API returned about 179 MiB in the CLI/graphics probes before the cube and 344 MiB for a sample requested during the cube run. These are browser-attributed page/worker allocations, distinct from process RSS and the configured guest address space. One machine and a quiet desktop leave software rendering, mobile memory pressure and prolonged activity unmeasured.

## What the integration costs

Estimates are engineering days for a first shippable implementation by someone familiar with Yore, based on the boundaries exercised here. They exclude cross-browser qualification.

| Piece | Observed result and remaining work | Estimate |
| --- | --- | --- |
| Terminal | Ghostty TerminalSurface exchanges console bytes and terminal sizes. Verified quit and relaunch. Add progress/error states, cancellation and mobile keyboard checks. | 1–2 days |
| Network | Yore's selected anonymous Wisp v1 endpoint works. BusyBox wget downloaded 577 bytes from example.com and exited 0. Worker mode accepts a serializable backend spec. It opens its own socket, bypassing the existing WispClient, live WAN changes and Yore LAN. Disabled or authenticated/v2 preferences leave the VM offline. A full adapter needs flow-control, auth, DNS, shutdown and a worker-side bridge or SDK extension. | 3–5 days |
| Nix closures | Offline preparer verifies narinfo Ed25519 fingerprints, follows signed references, decompresses each NAR, verifies its SHA-256 and size, and builds an offset index from the verified bytes. Read-only 9p opens fetch a guest file's byte range on demand. Symlink target lengths are necessary for the dynamic loader. Five pinned roots demonstrate the data path. A catalog still needs attribute/version and split-output selection, cache quotas, cancellation and a trusted lazy-fetch design. | 1–2 weeks |
| Wayland | The wlandr guest relay connects over vsock port 1023. wland's DOM-independent engine opens kwshm IDs, reads damaged ranges and emits packed RGBA rectangles. The outer worker reconstructs the image. The existing Yore Wayland window host accepts a caller-selected owner and maps each toplevel by connection/surface ID. Verified foot's title, shell and physical-key input. Popups/subsurfaces, pointer routing, resize negotiation, focus, clipboard, and window teardown under load need work. | 1–2 weeks |
| GL | KMS/virgl/WebGL2 produced visible changing pixels on a separate Yore surface. WebGL calls and readback stay in a worker. Replace throttled CPU readbacks with transferred frames, keep driver/library sets coherent and wire dmabuf presentation for GL Wayland clients. | 3–5 days for scanout, another 1–2 weeks for rootless GL |
| Yore VFS | The guest can list the active user's Documents folder and read the PDF signature through a live read-only /mnt/yore. Data is requested through a typed worker bridge. The spike exposes Documents automatically. A shipped UI should let the user select the directory and define write access. Writeback, aliases, changes during an open and failure recovery need tests. | 2–4 days |
| Clipboard and /Ctl | wland exposes selection operations and Yore's host already has text clipboard methods. /Ctl has transport-independent dispatch and uses port 1024, adjacent to the relay on 1023. Both are source-level feasibility findings. Neither bridge is enabled here. | 1–2 days each for text/control proof and access policy |
| Persistence | All guest-root changes in this app are ephemeral. The SDK has a serializable bundled data-disk spec backed by IndexedDB. OPFS needs a block/overlay backend available in its worker registry, single-writer ownership and flush-on-quit. | 1–2 days for IndexedDB, 3–6 for OPFS |
| Snapshots | SDK supports snapshot/restore with matching kernel, CPU count, devices and disk identity/generation. Mounts must be provided again and ordinary network/vsock sessions reset. Test detached PTYs, shared-file changes and reconnecting/repainting wland and GL. Suspend/resume was not exercised. | 3–5 days for CLI, additional GUI/GL qualification |

The GL shader path and window host can be reused independently. Feeding wlandr bytes directly to Greenfield would miss the relay's handle and buffer protocol. The spike reuses Yore's toplevel presentation below the compositor and keeps the wland transport and decoder together.

## Browser and kernel implications

The SDK explicitly checks WebAssembly.Suspending and WebAssembly.promising. Without JSPI this guest cannot boot. Its published support matrix lists Chrome/Edge 137+, Firefox 153+ and Safari 27+; only Chromium 156 was exercised here. SMP additionally needs shared memory and nested workers in an isolated context. Mobile, Safari, Firefox, SMP, production service-worker delivery and crash recovery remain release gates. The current serial fresh-filesystem preparation and full JSON index also have very different costs from trynix's lazy cache listings.

The pinned arch patch says it deliberately omitted its ancestor's Wasm binfmt, wasm32 and NOMMU pieces. Its ELF check requires AArch64, and start_thread initializes the emulated user register bank, PC and SP. The kernel and kwemu share wasm64 linear memory with Sv48 user page tables. A second native wasm32-linux-musl process type would need its own loader, task execution state, syscall/address translation, signals, fork/exec and snapshot semantics. The SDK's kwwasi host runner uses a separate worker and vsock port 1021. It shows host-side module execution is possible, but does not establish compatibility with Yore's Linux process ABI. Treat the hybrid as a kernel project of uncertain duration. [Pinned architecture patch](https://github.com/pithings/unkernel/blob/df6d726/kernel/patches/linux/wasm-add-the-Wasm-WebAssembly-architecture.patch)

The SDK is MIT. The project default is GPL-2.0-or-later, with GPL-2.0-only kernel/base components in this npm artifact. wland's JS is MIT and its compiled core/relay are MPL-2.0. Virglrenderer is MIT with separately licensed glue. Each Nix output adds its own obligations if mirrored. Before distribution, pin rebuildable corresponding sources in the required codebutler forks. Exact artifacts, hashes and license notices are in [SOURCE.md](../../../vendor/unkernel/SOURCE.md).
