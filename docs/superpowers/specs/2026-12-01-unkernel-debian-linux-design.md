# Linux on unkernel with Debian

**Issues:** #2616, #2617, #2619 (deferred: #2562, #2559)
**Status:** approved by Eric (2026-12-01)

## Why

Yore's Linux runs on nix-wasm: Linux compiled to wasm, with a pure wasm32 userspace. Every package must be cross-built, so the guest has only a small catalog, and every new program is an engineering task.

**unkernel** (pithings/unkernel) is a sibling of the same Linux `arch/wasm` port. It runs unmodified **aarch64** binaries through an in-kernel emulator with a JIT, so the existing aarch64 software world runs as published. The spike on `spike/unkernel-engine` ran GNU hello, Python, foot (as a real Yore window) and a GL cube inside Yore.

On an M1 Pro under Node, the head-to-head benchmark found:

| | unkernel | nix-wasm |
|---|---|---|
| Boot to a shell | **0.35 s** | 8.8–14.8 s |
| Process spawn | **1.2 ms** | 39–53 ms |
| Sustained compute | slower | **5–16× faster** |

Eric used unkernel.dev and judged it fast enough.

Moving away from Nix is the second half: with Debian, anyone can type `apt install foo` and get the program.

## Decisions (Eric, 2026-12-01)

- **unkernel becomes Linux's default engine.** nix-wasm stays as a selectable option, the way MMU/NOMMU is selectable today, and keeps its Nix-based system.
- **The default engine uses Debian** (aarch64, `apt`). Arch may come later as an option. Alpine is not planned. No Nix on the default engine.
- **Get it working ASAP**, but **with no regressions.** Everything the Linux service does today on nix-wasm must work on the default engine too (see "Integration parity").
- **No snapshots.** Boot is fast enough without them.
- **Network: the guest joins Yore's virtual LAN *and* reaches the Internet**, exactly as nix-wasm does today.
- **Debian images:** mirror unkernel's **published** images unchanged into our own R2. Yore's guest-side additions go in the kernel-side "kw layer" we build from our fork. We do not build Debian images ourselves.
- **Image updates reset the changes disk** for now: a new Debian image starts a fresh changes layer.
- **`~` lives on the changes disk.** Reset offers two separate options: "reset the system" and "also delete my home folder". It acts on the current engine only.
- **Read-only fetching of unkernel's published images is allowed** (approved like the Wine catalog's downloads from berrry.wine). No other contact with upstream.
- Settled in related tickets:
  - one tab per profile (#2560);
  - no migrations or compatibility layers: clean breaks;
  - use newer browser features where available, with a fallback.

## Goals

1. Opening Linux (the tray service, or a Terminal "Linux" shell) boots Debian on unkernel in about a second from a warm cache.
2. `apt install` works over YoreNet's Internet uplink, and the guest is a node on Yore's LAN.
3. The guest's changes (installed packages, files in `~`) survive reloads.
4. Every integration nix-wasm has today works on Debian (see "Integration parity").
5. nix-wasm is still available by choosing it.

## Non-goals (for now)

- Snapshots and suspend.
- Native wasm32 programs inside unkernel (nix-wasm `spike/wasm32-on-unkernel`). This is a 12–24+ week kernel project, parked.
- More than one CPU. Start with one CPU and measure SMP separately.
- The guest root living in YoreFS at `/Home/Library/linux` (#2562).
- Vulkan and video decode.
- Arch, Alpine, Ubuntu.
- Building our own Debian images.
- Safari and Firefox qualification beyond "it says plainly that it can't run". JSPI is required.

## Anti-goals

- **No main-thread engine work.** The kernel, the 9P/vsock host, virgl and the Wayland decoder all run in workers (`.claude/rules/workers.md`).
- **No puppeteering the guest from the host.** Environment and daemons belong in the guest. For us that means the kw layer, never keystrokes typed into a console (`.claude/rules/linux.md`). No app-specific code in shared layers.
- **No runtime third-party fetches.** Kernel and SDK are vendored. Images come from our R2 host with CORP and CORS. Guest network traffic goes only through Yore's vnet and Wisp uplink.
- **No contact with the upstream projects** beyond read-only downloads of published artifacts. Changes go to `codebutler/*` forks.

## Constraints

- **JSPI:** Chrome/Edge 137+, Firefox 153+, Safari 27+. Where it's missing, Linux says plainly that this browser can't run the Debian engine, and offers nix-wasm if it can run.
- **Cross-origin isolation** is already present.
- **Licensing:**
  - kernel and base: GPL-2.0(-only/-or-later);
  - SDK: MIT;
  - wland: MPL-2.0 plus MIT;
  - virglrenderer: MIT.
  - Every vendored binary must have rebuildable corresponding source in a `codebutler/` fork, pinned by commit.
  - Mirrored Debian images: record the exact Debian package versions of each image, so the corresponding sources are identifiable (snapshot.debian.org).
- **Version matching:** each published image declares the kernel interface version (`abi`) it needs, in `distros.json`. The pinned registry entry must name an image whose `abi` matches the kernel we vendor.
- **Platform layering:** the engine lives below `sdk/platform/` (a vendor capability). Apps stay DOM-free. The public face is `sdk/lib/linux.ts`.

## Approaches considered

1. **unkernel as an opt-in second engine.** nix-wasm stays default. Low risk, but most users would never see the fast engine or `apt`.
2. **unkernel with Debian as the default, nix-wasm selectable (chosen).**
3. **Switch outright and delete nix-wasm.** Rejected: keep it as an option for its compute speed and the native-wasm32 research.

For the image itself:

- **(a) Build Debian ourselves from the fork.** Full control, but a build pipeline to own.
- **(b) Mirror upstream's published images and put Yore's additions in the kw layer (chosen).** No image pipeline. Our additions work on any future distro.

## Design

### Engines behind one Linux service

`sdk/lib/linux.ts` today serves one engine with an MMU/NOMMU mode (`sdk/lib/linux/internal/mode.ts`, `apps/linux/index.ts` tray menu). The mode becomes an **engine choice**:

| Choice | Engine |
|---|---|
| **Debian (aarch64)**, default | unkernel |
| nix-wasm, MMU | nix-wasm |
| nix-wasm, NOMMU | nix-wasm |

- The tray menu's mode rows become these three, with the same shut-down-and-switch confirm.
- The stored key stays `yore.linux.mode` (values `debian`, `mmu`, `nommu`). An unknown or missing value means `debian`. This is a clean break.
- Both engines sit behind one internal engine interface: boot, console and pty sessions, shutdown, network attach, mounts, Wayland surfaces, guest services (`/Ctl`, tray, `/Linux`), page-hide flush. The rest of the Linux service talks only to that interface: the tray, the Terminal "Linux" shell provider, boot progress, the Applications menu.
- No caller branches on which engine is running.
- Each engine's data is separate.

### unkernel engine

- **Placement:** the SDK and kernel run **inline in one Yore module worker** (`sdk/platform/vendors/unkernel/`; `worker: false` inside that worker, see Network), one CPU, and guest RAM sized by device (2 GiB on desktops, less on small devices).
- **Terminal sessions:** each Terminal "Linux" session is an unkernel `kwtty` pty (vsock port 1022, a node-pty-shaped API), with real resize. The kernel console goes to the service log.

### Network: Yore LAN and the Internet

- The guest gets a real **Ethernet device on Yore's virtual network** (`vnet.addPort`, as nix-wasm's virtio-net does in `sdk/lib/linux.ts`). That gives it, the same way as nix-wasm:
  - LAN neighbors (other VMs, Sharing, shell and web serving);
  - vnet's DHCP and DNS;
  - the "Connect to the Internet?" consent;
  - every Network setting;
  - the Wisp uplink.
- unkernel's SDK accepts a raw-Ethernet `NetDevice` (`send(frame)` out, `kernel.receiveFrame(frame)` in), but only when the kernel runs inline: in its own `worker: true` mode it takes serializable specs only. So **Yore's engine worker hosts the kernel inline** (`createKernel({ worker: false, … })` inside our module worker, which keeps it off the page's main thread). The worker then bridges frames over a `MessagePort` to the page's `vnet.addPort` stream. No fork change is needed for this. The same inline hosting lets us pass a `SoundSink`, `Fs` mounts and vsock listeners directly.
- The SDK's built-in Wisp socket backend is **not** used.
- **Off means off:** with the virtual network disabled, the guest has no network device. With the Internet uplink off, the guest still has the LAN, and the consent prompt behaves as on nix-wasm.

### Files

- **`/mnt/yore`:** the SDK's 9P-over-vsock mounts with a typed bridge to the VFS, as in the spike. Writable paths follow today's nix-wasm rules.
- **`/Linux` in Filer:** a reverse-9P server in the guest dials out over vsock (port 1025, as nix-wasm's `ninepd` does), and the existing `guest-fs.ts` mounts it at `/Linux`. Only the guest-side agent is new.

### Guest services: the kw layer

Yore's guest-side pieces ship as **static aarch64 binaries plus config in the kw layer** of our kernel bundle. That layer is in memory, sits above the distro (`lowerdir=/kw/layer:/kw/distro`), and is built from `codebutler/unkernel`. They start from Debian's `kw-init`, which runs sysv runlevel 2: the kw layer adds `/etc/init.d/yore-guest` and its `/etc/rc2.d` link, which the overlay places in the root. They are never typed in. They are:

- the **`/Ctl` agent** (open app, clipboard, notify): nix-wasm's `userspace/yorectl.c` built static for aarch64, on vsock 1024 (keep unkernel's `va` device off; its `VA_PORT` is also 1024). It reuses the transport-independent `/Ctl` dispatch (`sdk/lib/emulator/internal/guest-ctl`);
- the **clipboard bridge**: text, through wland's selection operations and Yore's clipboard seam;
- the **guest tray agents**: tray icons and notifications on the protocol `guest-tray.ts` reads (port 1026), from nix-wasm's `userspace/guest-status-notifier.c` and `userspace/x11-tray-bridge.c` (branch `feat/x11-tray-bridge-main`) built static for aarch64;
- the **reverse-9P server** for `/Linux`: nix-wasm's `userspace/ninepd.c` built static for aarch64 (vsock 1025, dials out to CID 2);
- **identity**: the default user and hostname are set from Yore's screen name and computer name, which the agent reads from boot configuration;
- the **apt-list refresher**: a timer that runs `apt update` when the lists are over a week old and the network is up.

### Integration parity (no regressions)

Every row must work on Debian in phase 1:

| nix-wasm today | Debian on unkernel |
|---|---|
| Terminal "Linux" sessions | `kwtty` ptys |
| Wayland apps as Yore windows | wland relay → Yore's Wayland window host |
| Xwayland | Xwayland in the image (xwayland-satellite) → the same windows |
| Guest audio | unkernel's ALSA (`kwsnd`) → Yore's audio context, like `guest-audio.ts` (with master volume and mute) |
| `/mnt/yore` | SDK 9P mounts |
| `/Linux` in Filer | Reverse-9P agent |
| Tray Applications menu from `.desktop` files, and `launchGuestApp` | Read from `/Linux`, as today |
| Guest tray icons and notifications | Tray agent, port 1026 |
| `/Ctl` (open, clipboard, notify) | `/Ctl` agent |
| Text clipboard | Clipboard bridge |
| LAN and Internet networking | vnet port + frame bridge |
| Persistent changes | Changes disk (below) |
| Boot progress, Reset, page-hide flush | Same service paths |

Guest GL (virgl) also comes in phase 1 for parity of capability. GL Wayland clients go through the scanout window behind a flag until #2555's buffer path lands.

### Wayland

- The wland relay (`wlandr`, vsock port 1023) is already in upstream's Debian image. Its stream is decoded by wland's engine in a worker, and each toplevel maps to a Yore window through `sdk/lib/linux/internal/wayland-window-host.ts`. Greenfield is not used for this engine.
- Popups and subsurfaces, pointer routing, resize negotiation, focus, cursors and teardown under load must all work.
- Phase 1 keeps the spike's frame path. Removing the extra copies is #2554.

### Debian image delivery

- **Source:** unkernel's published Debian image, chosen from their `distros.json` by `abi` match, checked against its sha256, and copied **unchanged** to R2 (`pc-packages`) under a versioned key, with a `latest.json` channel pointer.
- **Mirroring** is a manual workflow on the heavy runner, run with Eric's go-ahead (`publish=true`, like the Atlas discs).
- The workflow records the image's Debian package versions beside it.
- **Reading:** the engine worker reads the image with **HTTP range requests** from the production site itself: the Cloudflare Worker in `infra/production` (PR #2591), which already answers ranges correctly for its large files, gains a `/packages/linux-debian/` route on the `pc-packages` bucket. It is same-origin on yore.computer, and CORS (with exposed `Content-Range`/`ETag`) for previews and localhost. (The earlier plan of patching the preview Worker is dropped.) unkernel's `HttpBase` requires `206 Partial Content` with `Content-Range` and an `ETag`.
- **Read order:** the boot prefix first, the warm set second, the rest on first read. This follows unkernel's erofs layout, whose header gives prefetch and background offsets.
- **Caching:** read pieces are cached in OPFS (Cache API as a fallback).
- **Registry:** a channel row in `sdk/system/packages/internal/registry.ts`, owned by the Linux app's `packages` field. Add/Remove Programs shows its size and offers:
  - **Make available offline** (downloads the rest of the image);
  - **Remove** (cached pieces and the changes disk).

### Persistence and Reset

- **Changes disk:** unkernel's overlay root, with the read-only Debian image below and an **ext4 changes disk** above (their `kwdata` template). `~` lives on it.
- **Storage:** unkernel's OPFS data-disk backend (`backend: "opfs"`, present in source 0.3.0 and later; the npm 0.2.0 build only has IndexedDB) where OPFS sync access is available, IndexedDB otherwise. Either can move to the shared store later (#2558).
- **Exclusive access:** one-tab ownership (#2560). Until that lands, take a per-disk Web Lock (`sdk/system/locks.ts`).
- **Flush:** on shutdown and page hide.
- **Persistent storage:** request `navigator.storage.persist()` before the first large write (#2559).
- **Image updates:** when the pinned image changes, the system part of the changes disk is reset (`~` kept, as with Reset's first option), after telling the user.
- **How a system reset runs:** the host boots with `yore.reset=system` on the kernel command line. Our fork's initramfs `init` (the kw base, which we build) clears `/data/distros/<name>/{upper,work}` except `upper/home` before mounting the overlay. This is image behavior triggered by boot configuration, not host puppeteering. "Also delete my home folder" deletes the whole changes-disk store on the host.
- **Reset Linux** (tray menu): a confirm with two separate options, "reset the system" and "also delete my home folder". It acts on the current engine only.

### Vendoring and build

- Fork `pithings/unkernel` and `pithings/wland` to `codebutler/`.
- Build the SDK, kernel bundle (including our kw-layer additions), virgl, the Vulkan shader translator and wland from pinned fork commits, with `vendor/unkernel/build.sh` (`.claude/rules/vendoring.md`).
- Commit the built artifacts under `vendor/unkernel/`, and record versions, hashes and licenses in `vendor/unkernel/SOURCE.md`.
- Generic fixes go to the forks.
- The spike's npm-extracted files are replaced.
- The spike's Nix closure preparer (`vendor/unkernel/prepare-store.mjs`) is deleted.

### Instrumentation

Ship a flag-gated debug log behind `localStorage["yore.linux.unkernelDebug"]="1"`, with the prefix `[linux-unkernel-<area>]`. It covers:
- boot milestones;
- range fetches and cache hits;
- vsock ports;
- network frames and Wisp;
- Wayland surfaces;
- audio;
- disk flushes.

## Phases

1. **Phase 1:** everything above. It ships when every row of the parity table works.
2. **Phase 2:**
   - GL Wayland clients as normal windows (#2555);
   - the copy-free frame path (#2554);
   - Vulkan;
   - SMP.
3. **Later:**
   - the root in YoreFS (#2562);
   - the shared OPFS store (#2558);
   - keeping changes across image updates;
   - Arch.

## Acceptance for phase 1

Verified in a real browser (agent-browser, Chromium), with screenshots, from a fresh profile, and compared against nix-wasm on main for each parity row.

1. **Boot:** open a Terminal "Linux" session and a Debian prompt appears, with your screen name as the user and your computer name as the host. Record cold and warm boot times.
2. **Networking:**
   - `apt install -y cowsay && cowsay hi` works over the uplink;
   - the guest gets a vnet address and can reach another LAN service;
   - with the Internet off, the consent prompt appears;
   - with the virtual network off, there is no network device.
3. **Persistence:** after a reload, `cowsay` and a file in `~` are still there. Reset's two options each do what they say.
4. **Apps:**
   - `foot` and an X11 app (`xeyes`), installed with apt, open as Yore windows; typing, clicking, resizing and closing work;
   - a GTK app shows in the tray's Applications menu and launches from it;
   - `paplay`/`aplay` sound plays through Yore's volume.
5. **Desktop integration:**
   - `ls /mnt/yore` shows the Yore folders;
   - Filer's `/Linux` shows the guest;
   - clipboard works in both directions;
   - `/Ctl` open and notify work;
   - a guest tray icon appears.
6. **Engine switching:** switching to nix-wasm NOMMU and back works, each engine boots, and their data stays separate.
7. **Unsupported browsers:** a browser without JSPI shows the plain message.
8. **Gates:**
   - `bun run typecheck`, `bun run lint`, `bun run format:check`;
   - the Linux unit tests;
   - the Linux e2e, kept for nix-wasm and added for Debian.

## Left to the builder

- The module layout below `sdk/platform/vendors/unkernel/`, the engine interface's shape, and the frame-bridge design inside the fork.
- How each kw-layer agent is built (Zig, or C with musl, static).
- How the agents get boot configuration (cmdline, a vsock config query, or a 9P file).
- The registry id and the R2 key layout.
- Guest RAM sizing rules.
- Eviction of cached image pieces.
- The wording of the tray menu, Reset and the JSPI message.

## Related

- Spikes:
  - `spike/unkernel-engine` (pc; notes `docs/superpowers/notes/2026-11-29-unkernel-spike.md` on that branch);
  - `spike/wasm32-on-unkernel` (nix-wasm, `spikes/wasm32-on-unkernel/FINDINGS.md`);
  - benchmark at `/tmp/claude-501/bench-wasm-vs-unkernel/RESULTS.md`.
- Tickets: #2553, #2554, #2555, #2556, #2557, #2558, #2559, #2560, #2562; nix-wasm#260 (applies only to the nix-wasm option now).
