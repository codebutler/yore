# vendor/executor — Executor 2000 (classic Mac OS API reimplementation) as wasm

Runs 68k (and some PowerPC) classic Mac OS applications **without any Apple
ROM or system software** — the Wine of classic Mac OS. Executor reimplements
the Mac Toolbox/QuickDraw/HFS APIs natively and interprets the guest's 68k
code with syn68k (portable NONNATIVE interpreter). Its "Browser" (a Finder
replacement) and a minimal System file are embedded in the binary via cmrc,
so the desktop boots from nothing.

- **Source of record:** https://github.com/codebutler/executor (Eric's fork).
  Generic fixes go **into the fork**, not into `patches/` here. Rule:
  `.claude/rules/executor.md`.
- Upstream lineage: https://github.com/autc04/executor (Wolfgang Thaller's
  "Executor 2000" fork of ARDI's Executor, open-sourced 2008, MIT — see
  LICENSE; the optional cxmon debugger is GPLv2+, which makes the combined
  binary GPL-terms in practice, same as vendor/doom).
- Pinned revision: `f48f516b732a1ae1fde801291e732b7bc2e5451f` (codebutler/executor —
  `master`; [#8](https://github.com/codebutler/executor/pull/8) publishes the
  MacTCP resolver in a discoverable System Folder resource file;
  [#9](https://github.com/codebutler/executor/pull/9) retargets screen drawing
  ports after framebuffer resize and preserves SDL pixel depth;
  [#10](https://github.com/codebutler/executor/pull/10) preserves scrollbar
  drawing destinations instead of redirecting offscreen bitmaps to the screen;
  [#11](https://github.com/codebutler/executor/pull/11) mirrors offscreen
  control erases into rootless window buffers;
  [#12](https://github.com/codebutler/executor/pull/12) reconciles the actual
  List Manager scrollbar controls after `LSize`, even when a caller has
  already changed the view rectangle;
  [#13](https://github.com/codebutler/executor/pull/13) publishes a live
  rootless grow outline without resizing app pixels during synchronous
  `GrowWindow` tracking — rootless bridge ABI v5;
  [#14](https://github.com/codebutler/executor/pull/14) completes the Platinum
  Appearance Manager port M2–M4: WDEF 63/65/66/67, full SDK 1.0.4 `DrawTheme*`/
  `SetTheme*`/`GetTheme*`/registration APIs, beveled menu bar & dividers,
  full CDEF 2..31 control zoo, 21 color schemes & 18 highlight colors, 1-bit
  degradation, and visual diff harness;
  [#15](https://github.com/codebutler/executor/pull/15) exports `IDBFS` in
  `EXPORTED_RUNTIME_METHODS` for Emscripten 4+/7 compatibility)
  + the submodule SHAs recorded by that revision.
- Built with emscripten 7.0.0-git (Homebrew), boost 1.86.0, SDL2 source 2.32.10.
  Rebuilt 2026-12-22 from the same commit through `vendor/prefix-map-clang.sh`,
  so the assertion messages no longer hold the build machine's paths. SDL needs
  `vendor/doom/sdl2-audio-pthread.patch`, which `build.sh` now applies itself
  (it used to come from whatever SDL the emscripten cache already held).
  The build script uses Emscripten's local-port override to keep that SDL source
  pinned across Emscripten versions.
- **No app-specific hacks.** An emulator must behave the same no matter which
  program is loaded — no creator/title matching, no per-app engine carve-outs,
  no guest-binary patches that dodge missing Toolbox behaviour.

## Files
| File | What |
|---|---|
| `executor.mjs` | emscripten glue — ES module (`export default createExecutorModule`), MODULARIZE, pthreads, PROXY_TO_PTHREAD; post-processed by `patch-glue.mjs` |
| `executor.wasm` | the engine (~7–9 MB): syn68k + PowerCore + Toolbox/QuickDraw/HFS + embedded System/Browser/Printer resources + MacTCP veneer + rootless bridge |
| `build.sh` | reproducible pipeline: clone **codebutler/executor** at `EXECUTOR_REF`, run the fork's `scripts/apply-wasm-patches.sh`, emcmake+ninja, glue codemod |
| `patch-glue.mjs` | post-build glue codemod: shadow-DOM canvas lookup (`findEventTarget('#canvas')` → `Module.canvas`) — emscripten output shaping, not emulator behaviour |
| `patches/` | **empty.** Wasm submodule glue and every Toolbox fix live in the fork |
| `apps/*.bin` | seeded classic Mac apps (TeachText, Flynn, MacPaint, Geomys, Wallops, …) — packaging only; no engine hacks |
| `Browser.ad` | Embedded Browser's original AppleDouble resource fork (`res/Browser.ad` at the pinned revision); icon family 100 supplies the hub's Browser icon |
| `apps/customize-wallops.mjs` | restores the verified Wallops 2.2 resource fork, sets its 32-bit-clean SIZE flag and local Buzz server default (`10.0.2.1:6667`); CODE resources remain upstream-identical |
| `appearance/` | Upstream `--appearance mac\|windows` resource packs seeded by `executor-worker.ts` |


## What lives in the fork (not here)

The wasm port, wasm submodule patches (`patches/wasm/` +
`scripts/apply-wasm-patches.sh`), Mac Scrap ↔ clipboard bridge, always-colour
`GetNewDialog`, menubar gap fix, rootless 1-bit screen + `yorebridge`, MacTCP
`.IPP` veneer, TextEdit fixes, Platinum AM, Dialog/rootless chrome — all live
on https://github.com/codebutler/executor. **Do not reintroduce them as pc
patches.** `vendor/executor/patches/` stays empty.

## The `/mac` live sync-VFS volumes (VFSFS in the worker host — no engine code)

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

## The MacTCP `.IPP` networking veneer

Lives in the **fork** at `src/wind/mactcp_bridge.cpp` (registered in the
fork's `CMakeLists.txt` + `main.cpp`). The browser-side servicer is still
`js/apps/executor/mactcp-servicer.ts` (SAB → host sockets). Rebuild wasm
after bumping the pin to pick up MacTCP changes.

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

Bumping the pinned revision: update `EXECUTOR_REF` in build.sh and check out
that exact commit in any existing `$WORK/executor` checkout before rebuilding
(the script only checks out the pin when cloning a new source directory).
Verify the top-level source is clean and submodule edits are exactly the fork's
`patches/wasm/` patches, then rebuild and re-record the submodule SHAs here. If the emitted glue shape
changes, `patch-glue.mjs` fails loudly — update its match strings. Do not
hand-edit `executor.mjs`/`executor.wasm`.

MacTCP and other engine sources live in the **codebutler/executor** fork —
edit there, bump `EXECUTOR_REF`, rebuild. Never hand-edit the emitted
`executor.mjs`/`executor.wasm`. Emscripten (`emcc` on PATH or `$EMSDK` set)
is required and is NOT in the default container — install per session (see
`.claude/rules/vendoring.md`).

Submodule SHAs at the pinned revision:
- syn68k `efdecf34c0ae83a85bc058a8717852c0e15dbfae`
- PowerCore `143361c27275aae884c5bef3813e5c864ee03769`
- multiversal `1170bce4c98f1956ad73ca335479d510cd6e8620`

## Repackaging Wallops

The original release is [Wallops 2.2](https://jcs.org/wallops/wallops-2.2.sit),
archive SHA256 `adc2b473664ec0960b5b028335566831dd69f4a1de40f79e22bf1337292cca88`.
Extract it with `unar -forks visible`, then pass the resulting AppleDouble
resource file to the packaging script:

```sh
node vendor/executor/apps/customize-wallops.mjs /path/to/wallops-2.2/Wallops.rsrc
bun test apps/executor/wallops-package.test.ts
```

The script checks the original resource-fork hash before replacing the fork in
the existing MacBinary container. It changes only the default-server string and
SIZE -1's 32-bit-clean flag. The regression test reverses those two allowed
changes and compares the entire fork against the verified original hash.

Historical bundles contained executable workarounds, including a branch into
`ValidRect` without its stack argument. Those patches must not be reintroduced;
missing Toolbox or MacTCP behavior belongs in the Executor fork.
