# vendor/executor — Executor 2000 (classic Mac OS API reimplementation) as wasm

Runs 68k (and some PowerPC) classic Mac OS applications **without any Apple
ROM or system software** — the Wine of classic Mac OS. Executor reimplements
the Mac Toolbox/QuickDraw/HFS APIs natively and interprets the guest's 68k
code with syn68k (portable NONNATIVE interpreter). Its "Browser" (a Finder
replacement) and a minimal System file are embedded in the binary via cmrc,
so the desktop boots from nothing.

- Upstream: https://github.com/autc04/executor (Wolfgang Thaller's
  "Executor 2000" fork of ARDI's Executor, open-sourced 2008, MIT — see
  LICENSE; the optional cxmon debugger is GPLv2+, which makes the combined
  binary GPL-terms in practice, same as vendor/doom).
- Pinned revision: `27bc5d88d448732e10bd3b988cf71aa329e5571b` (master,
  2026-07) + the submodule SHAs recorded by that revision.
- Built 2026-07-25 with emscripten 3.1.74, boost 1.86.0, SDL2 port 2.32.10
  (rebuilt for always-color `GetNewDialog` + menubar clip fix; prior Scrap
  bridge rebuild was 2026-07-18).
- **This is upstream's first wasm build as far as we know** — no wasm/
  emscripten support exists upstream; everything wasm-specific is in
  `patches/` + the build pipeline here.

## Files

| File | What |
|---|---|
| `executor.mjs` | emscripten glue — ES module (`export default createExecutorModule`), MODULARIZE, pthreads, PROXY_TO_PTHREAD; post-processed by `patch-glue.mjs` |
| `executor.wasm` | the engine (~7.5 MB): syn68k 68k interpreter + PowerCore PPC + the whole Toolbox/QuickDraw/HFS reimplementation + embedded System/Browser/Printer resources |
| `build.sh` | full reproducible pipeline (boost via b2, SDL2 port seed, clone+patch+emcmake+ninja, glue codemod) |
| `patch-glue.mjs` | post-build glue codemod: shadow-DOM canvas lookup (`findEventTarget('#canvas')` → `Module.canvas`) — required because MODULARIZE hides `specialHTMLTargets` from the app (same approach as `vendor/doom/patch-offthread-glue.mjs`) |
| `patches/*.patch` | our wasm port, applied on top of the pinned SHAs (below) |
| `pc_vfs/mactcp_bridge.cpp` | the MacTCP `.IPP` networking veneer (#711); copied into `src/wind/` + registered by `pc_vfs/integrate.py` (see below). (The `/mac` FILE bridge that used to live beside it is retired — `/mac`/`/ext` are VFSFS mounts made by the worker host now; see "The `/mac` live sync-VFS volumes" below) |
| `apps/TeachText.bin` | Apple's System 6 TeachText 1.2 (APPL/ttxt) in MacBinary form — a default Mac app the Executor hub seeds into `/Home/Library/Mac` next to the Browser. Extracted from `vendor/minivmac/System-6.0.8.dsk` (already vendored): strip the 84-byte DiskCopy 4.2 header (`dd bs=1 skip=84`), `hmount` the HFS image, `hcopy -m ":TeachText"` (hfsutils). Same Apple system-software provenance as the disk image itself |
| `apps/Flynn.bin` | [Flynn](https://github.com/ecliptik/flynn) v1.10.2 (APPL/FLYN) — a Telnet/Finger client for classic 68k Macs, the showcase app for the MacTCP `.IPP` veneer (#711). ISC — see `apps/Flynn.LICENSE`. Extracted from the upstream release disk (`Flynn-1.10.2.dsk`): `hmount` + `hcopy -m ":Flynn"` (hfsutils). Re-extract from a newer release the same way; bump the seed only when the binary changes |
| `apps/MacPaint.bin` | MacPaint 1.3 (APPL/MPNT) — Bill Atkinson's bitmap editor. Apple donated the source to the Computer History Museum for non-commercial use; this binary is the [Gryphel Project](https://www.gryphel.com/c/sw/general/macpaint/) rebuild (`macpaint-1.3-gry2.zip`, md5 `e1d1ffde44cbc14f86d9034429befb55`). Non-commercial — see `apps/MacPaint.LICENSE`. Extracted from the Gryphel HFS disk: `hmount` + `hcopy -m ":MacPaint"` (hfsutils) |
| `apps/Geomys.bin` | [Geomys](https://github.com/ecliptik/geomys) v1.2.1 (APPL/GEOM) — a Gopher browser for classic 68k Macs (MacTCP, Gopher+, themes). ISC — see `apps/Geomys.LICENSE`. Extracted from the upstream release disk (`Geomys-1.2.1.dsk`): `hmount` + `hcopy -m ":Geomys"` (hfsutils). Re-extract from a newer release the same way; bump the seed only when the binary changes |
| `appearance/` | Upstream `--appearance mac\|windows` resource packs (`mac.rsrc` / `windows.rsrc` + AppleDouble `.ad` sidecars). Not in the cmrc extract set — seeded into each instance System Folder by `executor-worker.ts` so the hub Settings appearance toggle works. See `appearance/README.md`. |

## What the patches do (the actual wasm port)

- **`executor-syn68k.patch`** — `syn68k_public.h`: recognize `__wasm__` as a
  little-endian, no-QUADALIGN CPU; `syngen/CMakeLists.txt`: link the build-time
  code generator with `-sNODERAWFS` so it runs under node
  (CMAKE_CROSSCOMPILING_EMULATOR) with real-filesystem access.
- **`executor-powercore.patch`** — same endianness recognition +
  node-runnable `powergenerator`.
- **`executor-multiversal.patch`** — dedupe a repeated `.clang-format` key;
  strict newer clang-format rejects the file, which made the ruby API
  generator silently emit **empty headers** (every generated file is piped
  through clang-format).
- **`executor-main.patch`** —
  - `src/CMakeLists.txt`: node-runnable host codegen tools (map_to_c,
    mkseedtables…); the emscripten link flags for the final executable
    (PROXY_TO_PTHREAD, pthread pool, memory growth 256 MB→1 GB, wasm
    exceptions, MODULARIZE/EXPORT_ES6, FORCE_FILESYSTEM, idbfs, FS_DEBUG —
    the latter compiles in `FS.trackingDelegate`, which the app's live
    /Home/Mac mirror rides for outbound change tracking).
  - `src/util/macstrings.h`: libc++ ≥ 19 removed `char_traits<unsigned
    char>`; re-provide it (`mac_string` is `basic_string<unsigned char>`).
  - `src/quickdraw/rawpatblt.cpp`, `rawsrcblt.cpp`: the QuickDraw blitter
    dispatch called the generated computed-goto stub functions through a
    `void(*)(...)` cast, but they return `const void* const*` — fine on
    native ABIs, an instant **"null function or function signature
    mismatch"** trap on wasm (exact-signature indirect calls). Cast to the
    real signature.
  - `src/time/syncint.cpp`: route emscripten onto the portable timer-thread
    interrupt path (the Windows one) — no `SIGALRM`/`pthread_kill` in wasm.
  - `src/serial.cpp`: take the TERMIO path (musl has the ioctl numbers) and
    provide the missing SysV `struct termio`; serial opens just fail at
    runtime, which is correct for a browser.
  - `src/osutil.cpp`: `SetDateTime` → `clkWrErr` (can't set the host clock).
  - **pc rootless-windows bridge** (`src/wind/pcbridge.{h,cpp}`, new; hooks
    in `windInit/windSize/windMisc/windDisplay/windRootless`, `cquick.h`,
    `qStdRgn.cpp`, `sdl2.cpp`): env-gated (`PC_ROOTLESS_WINDOWS=1`). Screen
    depth is 1-bit under rootless (`--bpp 1` / SDL default when
    `PC_ROOTLESS_WINDOWS=1`) so classic smashers see a real `screenBits`
    BitMap + synced `LM(ScreenRow)`. Color (`CGrafPort`) windows still get
    PRIVATE 32bpp winbufs; B&W (`GrafPort`) windows stay screen-backed and
    the bridge expands `screenBits` into a host-only 32bpp display buffer
    on publish (`executor-rootless-1bit.patch`). Frame chrome for those
    screen-backed windows still redirects through `PcFrameRedirect` into
    the display buffer (struct regions often sit above the screen). The
    same patch strips classic 24-bit `HLock` tags (high byte `0x80`) in
    `SYN68K_TO_US_CHECK0_CHECKNEG1` so non-32-bit-clean apps (MacPaint's
    `SetTitle` → locked `StringHandle^^`) don't OOB on toolbox StringPtrs.
    For private-buffer windows the port's bits get a **biased baseAddr**
    (`real − (gy·rowBytes + gx·4)`) so the classic dual-duty
    `portBits.bounds` (pixel addressing AND LocalToGlobal) is untouched;
    `CalcVis` skips occlusion (each window owns its full content);
    `active_screen_addr_p` treats window buffers as screen-like bits
    (depth inference + blit specialization); the QuickDraw dirty-accrue
    sites route window-buffer damage into per-window dirty rects. Window
    Manager mutations publish a **seqlock'd snapshot table**
    (`pc_rootless_table()` export; 16-word header + 64×32-word slots,
    layout mirrored in `js/apps/executor/rootless-window.ts`) that the page
    polls per rAF to mount one pc window per Mac window; mouse/keyboard
    come back through an SPSC **input ring** (`pc_rootless_ring()`),
    drained on the SDL thread into the stock IEventListener callbacks
    (`SDL_WaitEventTimeout(4)` bounds injection latency). Input types
    include mouse/key, screen-resize, host-raise (`SelectWindow`), and
    host app focus → `suspendEvent` / `resumeEvent` (types 7/8) — rootless
    has no SDL window that receives `FOCUS_LOST`/`FOCUS_GAINED`, so the
    page pushes these when the Executor group's `.active` state flips,
    matching the stock SDL/Wayland front-ends. Exports ride
    `-sEXPORTED_FUNCTIONS` + `HEAPU8,HEAPU32` in EXPORTED_RUNTIME_METHODS.
  - `src/file/fileMisc.cpp` + `src/toolevent.cpp`: `ROMlib_rescanMacVolumes()`
    — re-scan the `MacVolumes` paths for disk images that appeared since
    boot (dedup'd via a mounted-set), wired to `dofloppymount()` so the
    Browser's File ▸ Check For Disk mounts newly-dropped images at runtime
    (the original `futzwithdosdisks` body is host-floppy machinery,
    `#if false`'d upstream).
- **`executor-scrap.patch`** (issue #659) — the Mac Scrap ↔ pc-clipboard
  bridge. `sdl2.cpp`/`sdl2.h`: override the vdriver's `putScrap`/`getScrap`
  for the `'TEXT'` flavor, calling two hooks the page installs on the Module
  (`pcPutScrap` / `pcGetScrapText`, wired in
  `js/apps/executor/executor-window.ts`) via `MAIN_THREAD_EM_ASM` — main()
  runs on a pthread whose JS scope can't see pc's modules, and pc's clipboard
  mirror is synchronous, so the proxied main-thread call returns a value in
  time for `getScrap`. Non-TEXT flavors fall through to the base in-memory
  Scrap. This is what makes copy/paste cross the per-instance engines (each
  had its OWN Mac Scrap after #656) and reach the rest of pc. NOT via
  `SDL_SetClipboardText`/`SDL_GetClipboardText`: SDL2's emscripten port
  doesn't implement those against the browser (they'd hit a per-module
  in-memory buffer), so the bridge goes straight to pc's clipboard.
  `CMakeLists.txt`: add `_malloc`/`_free` to `EXPORTED_FUNCTIONS` (the JS
  side of `getScrap`'s `MAIN_THREAD_EM_ASM` allocates the return buffer, the
  C++ side frees it). MUST apply AFTER `executor-main.patch` (both edit
  `sdl2.cpp`/`sdl2.h`/`CMakeLists.txt`).
- **`executor-color-dialogs.patch`** — `GetNewDialog` always creates a color
  dialog (`color_p = true`), matching `NewColorDialog`. Classic Toolbox only
  used a `CGrafPort` when a `dctb`/`ictb` was present; otherwise
  `NewWindow` made a B&W `GrafPort`. Under our 32bpp rootless buffers that
  B&W port leaves `FrameRect`/`FrameRoundRect` for edit-fields and push
  buttons invisible (Flynn's Connect dialog — labels fine, chrome gone —
  while TeachText's `NewColorDialog` alerts looked correct). Also
  `PenNormal()` + `RGBForeColor(black)` before editText `FrameRect` in
  `dialHandle.cpp`. Do **not** paper this over by injecting `dctb` into
  guest apps that render fine on a real Mac.
- **`executor-menubar-gap.patch`** — `mbdf_draw` / hilite use
  `r.bottom = MBarHeight` (QD rects exclude `bottom`). The previous
  `MBarHeight - 1` left the bottom rule row outside the clip, so `LineTo`
  was a no-op and any MBarHeight/GrayRgn skew showed up as a garbage strip
  under the bar.
## The `/mac` live sync-VFS volumes (VFSFS in the worker host — no engine code)

The guest's `/mac` + `/ext` folders read **live** from the pc desktop VFS with
**zero engine-side code**: the module is instantiated in a dedicated Worker
(`js/apps/executor/executor-worker.ts`), which makes that worker the "main
runtime thread" every `PROXY_TO_PTHREAD` FS syscall proxies to — a thread
where `Atomics.wait` is legal — so the worker simply `FS.mount`s the shared
VFSFS backend (`js/sync-fs/emscripten-vfs-fs.ts`, Strategy A of
`docs/vfs-sync-api-plan.md`) at each prefix in `preRun`. Every FS path — the
raw syscalls `fopen`/boost streams compile down to included — hits the FS
layer and blocks on a futex `SyncVfsClient` over a standalone SAB; the page's
`createMacVolumeServicer` (`js/apps/executor/mac-volume-{servicer,backing}.ts`)
services it against the real VFS, synthesizing the BasiliskII `.finf`/`.rsrc`
sidecars from record xattrs.

History (why there's no C bridge anymore): the first live-`/mac`
implementation was a **Strategy-B C bridge** (`pc_vfs_bridge.cpp` — strong
overrides of the public libc symbols + dir `--wrap` flags, blocking the
emulator pthread on an in-heap futex ring), needed because the module was
then instantiated on the *page*, whose main thread cannot block. Its
structural flaw surfaced as pc#711: stdio streams reach musl's **raw internal
syscalls below the public symbols** (musl's `fopen` calls
`__syscall(SYS_openat)` directly, never the `open()` function), so a boost
`ifstream` of a synthesized `.finf` sidecar read zero bytes → every
double-clicked app's Finder type came back 0 → the Browser booted instead of
the app. An interim source patch (`executor-pc-vfs-finf.patch`) converted the
stream call sites to POSIX; the worker migration made both the bridge and the
patch unnecessary and they were **deleted** (the pristine upstream stream
code now works unmodified). Two operational notes that outlived the bridge:
- **errno ABI**: this emsdk-4.x glue compiles musl with **WASI errno
  numbering** (ENOENT=44). The worker passes `wasiErrno` to `createVfsFs` —
  without it the first missing-file probe surfaced as EACCES and boost's
  throwing `is_regular_file` overload killed the emulator pthread.
- **Debug**: `localStorage["cb.executor.vfsDebug"]="1"` narrates every VFSFS
  client round in the worker (`[pc-vfs]` lines) — the successor of the
  bridge's `PC_VFS_DEBUG` env flag.
- **Multi-mount (#660 "run from anywhere"):** one `SyncVfsClient`, one
  per-prefix wrapper each mounted at its own emscripten path; the servicer's
  router dispatches full guest paths. "/mac" ↔ /Home/Library/Mac (writable)
  is mounted at boot; launching a classic app in place adds a READ-ONLY mount
  of its containing folder (an ISO, /Network, /Home/Documents) at a fresh
  prefix, so the app runs without being copied into the Mac folder first.

## The MacTCP `.IPP` networking veneer (`pc_vfs/mactcp_bridge.cpp`, #711)

Executor ships NO Apple drivers, so — unlike Basilisk II / SheepShaver / Mini
vMac, which shim networking at the Ethernet-frame layer and let the guest's REAL
Apple MacTCP/OT do TCP — there is no MacTCP inside Executor to hand frames to.
`mactcp_bridge.cpp` IS a from-scratch MacTCP reimplementation: a Device Manager
native driver named `.IPP` (registered via `RegisterDriver`, the serial.cpp
template) that answers the classic MacTCP **client** csCodes, plus a `'dnrp'` DNR
code resource, translating each call into pc's shared **host-socket seam**
(`js/vnet` `hostConnect`, #703's second consumer — Wine's winsock was the first).
So an Executor app's socket comes out of pc's own IP (the gateway, 10.0.2.1),
exactly like a pure-JS app; apps in Executor are **pc apps**, not a guest host —
no per-runtime DHCP lease or virtual NIC (#711).

- **Transport:** a futex ring (`_pc_mactcp_ring()`), SAME layout + protocol as
  the `/mac` sync-VFS ring, but carrying the net `SOCK_*` / `RESOLVE` /
  `LOCAL_ADDR` ops (`js/kernel/wasi/futex.ts`). A SEPARATE ring so a blocking
  `TCPRcv` parked on the net futex never stalls a `/mac` file call. The
  browser-main servicer is `js/apps/executor/mactcp-servicer.ts`, which drives the
  same `net-bridge` machinery the terminal's curl uses.
- **Surface:** TCP (`TCPCreate`/`ActiveOpen`/`Send`/`Rcv`/`Close`/`Abort`/
  `Status`/`Release`), UDP (`UDPCreate`/`Read`/`Write`/`Release`), `ipctlGetAddr`
  → pc's gateway IP, and DNR (`OpenResolver`/`StrToAddr`/`AddrToStr`/`AddrToName`)
  via a 6-byte `JMP.L <magic>` `'dnrp'` resource that trampolines into a native
  callback reading the dnr.c C-convention args off the 68k stack.
- **The one hard new piece (async completion):** Device Manager dispatch is
  synchronous, so a synchronous `TCPRcv` simply blocks on the futex (correct —
  the whole Mac blocks under real MacTCP synchronous mode). An ASYNC `TCPRcv`
  with no data buffered returns `inProgress` and is completed later by a native
  **VBL task** that polls the parked receive non-blocking each tick and fires the
  guest completion routine when data arrives — the Time Manager/VBL wasn't wired
  to the Device Manager before.
- **Activation:** the JS side (`executor-window.ts`) feature-detects
  `_pc_mactcp_ring`, so an engine built WITHOUT this bridge simply has no
  networking and still boots. **A wasm rebuild (`build.sh`) is required to
  activate it.** The live WAN path (a real MacTCP app reaching the *internet*)
  is a deploy spot-check — the sandbox can't reach a Wisp relay, the same
  constraint #703 documented for the Wisp half.
- **In-engine self-test (verified working).** The LAN path IS exercisable
  headless. Set `localStorage["cb.executor.netSelfTest"]="<host>:<port>:<msg>"`
  (default `10.0.2.1:7:HELLO MACTCP`) before launching a Mac app: at boot the
  driver runs a real `OpenDriver(".IPP")` + `TCPCreate`/`TCPActiveOpen`/`TCPSend`/
  `TCPRcv` round-trip and logs a `[mactcp] SELFTEST PASS/FAIL` line. Verified
  end-to-end against a gateway echo service — the guest connects and sends the
  exact bytes through the ring → servicer → `hostConnect` → lwIP LAN. Only runs
  when the env var is set; point it at a REACHABLE echo (a blocking `TCPRcv`
  against a peer that never replies would park the boot thread). The
  browser-side driver is `js/apps/executor/mactcp-servicer.ts`.

Registered into the build by `pc_vfs/integrate.py`: the source file is added
to `wind_sources`, `_pc_mactcp_ring` to
`EXPORTED_FUNCTIONS`, and a `pc_mactcp_init()` call is injected into `main.cpp`
right after `InitResources()` (System file current → the `'dnrp'` `AddResource`
lands where `GetIndResource` finds it; `RegisterDriver` runs before any app
launches).

## Architecture notes (for the app side)

- `-sPROXY_TO_PTHREAD`: `main()` runs on a pthread; the SDL2 event loop
  lives there, and Executor spawns its emulator thread + timer thread on
  top (pthread pool size 8). The desktop's main thread only services
  proxied canvas/event work — same model as vendor/doom.
- Rendering is SDL2's **software** path (`SDL_Surface` blit +
  `SDL_UpdateWindowSurface`); upstream's sdl2 frontend never creates an
  accelerated renderer, so no OffscreenCanvas/EGL-on-worker problems.
- Boot: `createExecutorModule({ canvas, arguments, ... })`. On first run it
  self-extracts `~/.executor/System Folder` (System, Browser, Printer,
  godata.sav) from cmrc-embedded resources into the emscripten FS, then
  boots to its desktop. `--size WxH` sets the framebuffer size. Useful env
  overrides (via `Module.preRun` + `ENV`): `SystemFolder`, `Configuration`,
  `MacVolumes`, `ExecutorDirectoryMap`.
- The FS is MEMFS; `-lidbfs.js` is linked so the app can mount IDBFS for
  persistence. `FS`, `callMain`, `PThread`, `ENV` are exported runtime
  methods. FS syscalls from the pthreads are proxied to the main runtime
  thread, so `FS.trackingDelegate` (FS_DEBUG) fires in the page's JS context
  — that's what makes a live outbound file mirror possible.
- Requires cross-origin isolation (SharedArrayBuffer) — pc already runs
  under COOP/COEP.

## Refresh

```sh
# emscripten required (see .claude/rules/vendoring.md): emcc on PATH or $EMSDK set
bash vendor/executor/build.sh
```

Bumping the pinned revision: update `EXECUTOR_REF` in build.sh, re-run, fix
patch conflicts, re-record the submodule SHAs here. If the emitted glue shape
changes, `patch-glue.mjs` fails loudly — update its match strings. Do not
hand-edit `executor.mjs`/`executor.wasm`.

The editable source for the MacTCP veneer is `pc_vfs/mactcp_bridge.cpp` (+ its
CMake registration in `pc_vfs/integrate.py`) — edit those and re-run `build.sh`;
never hand-edit the emitted artifacts. Emscripten (`emcc` on PATH or `$EMSDK`
set) is required and is NOT in the default container — install per session (see
`.claude/rules/vendoring.md`).

Submodule SHAs at the pinned revision:
- syn68k `efdecf34c0ae83a85bc058a8717852c0e15dbfae`
- PowerCore `143361c27275aae884c5bef3813e5c864ee03769`
- multiversal `1170bce4c98f1956ad73ca335479d510cd6e8620`
