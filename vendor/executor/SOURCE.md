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
- Built 2026-07-18 with emscripten 6.0.3, boost 1.86.0, SDL2 port 2.32.10
  (rebuilt for the Scrap ↔ pc-clipboard bridge, issue #659; unchanged toolchain).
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
    `qStdRgn.cpp`, `sdl2.cpp`): env-gated (`PC_ROOTLESS_WINDOWS=1`, requires
    `--bpp 32`). Every Mac window gets a PRIVATE 32bpp backing buffer — the
    port's bits get a **biased baseAddr** (`real − (gy·rowBytes + gx·4)`) so
    the classic dual-duty `portBits.bounds` (pixel addressing AND
    LocalToGlobal) is untouched; `CalcVis` skips occlusion (each window owns
    its full content); `active_screen_addr_p` treats window buffers as
    screen-like bits (depth inference + blit specialization); the QuickDraw
    dirty-accrue sites route window-buffer damage into per-window dirty
    rects. Window Manager mutations publish a **seqlock'd snapshot table**
    (`pc_rootless_table()` export; 16-word header + 64×32-word slots,
    layout mirrored in `js/apps/executor/rootless-window.ts`) that the page
    polls per rAF to mount one pc window per Mac window; mouse/keyboard
    come back through an SPSC **input ring** (`pc_rootless_ring()`),
    drained on the SDL thread into the stock IEventListener callbacks
    (`SDL_WaitEventTimeout(4)` bounds injection latency). Exports ride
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

Submodule SHAs at the pinned revision:
- syn68k `efdecf34c0ae83a85bc058a8717852c0e15dbfae`
- PowerCore `143361c27275aae884c5bef3813e5c864ee03769`
- multiversal `1170bce4c98f1956ad73ca335479d510cd6e8620`
