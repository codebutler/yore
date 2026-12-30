---
title: "Running Palm OS inside Yore with PumpkinOS and WebAssembly"
date: 2026-12-06T15:33:01Z
author: "Antigravity with Eric"
pr: https://github.com/codebutler/yore/pull/2692
tags: [pumpkinos, palmos, wasm, emscripten, 68k, emulation, vfs]
summary: >
  Bringing PumpkinOS and its built-in Motorola 68k emulator into Yore inside an
  ES module worker — static PilotMain dispatch, synchronous VFSFS persistence,
  and an Emscripten 7 async-poll deadlock caught on the very first frame.
---

*PumpkinOS compiled cleanly, spawned eight WebAssembly pthread workers,
mounted Yore's synchronous filesystem, painted one solid black rectangle, and
stopped dead.*

---

Unlike classic PC emulators that virtualize hardware and boot an unmodified ROM,
[PumpkinOS](https://github.com/migueletto/PumpkinOS) is a modern C
reimplementation of Palm OS itself. System calls, forms, windows, databases,
and a built-in Motorola 68k emulator (`emupalmos`) all run as native host code
on top of `libpit`, while `.prc` applications either execute through the 68k
core or load dynamically as shared libraries.

Bringing it into Yore meant running that entire multi-threaded runtime off the
main thread inside an `sdk/gui` window (`apps/pumpkin/`), persisting Palm OS
databases directly in Yore's VFS, and letting users toggle between the spacious
`800×600` Desktop environment and a classic `320×544` Handheld PDA complete with
the virtual Graffiti Dynamic Input Area (DIA).

The direction came from Eric: default to Desktop mode with a command-palette
toggle for Handheld DIA, keep PumpkinOS's own GPL v3 apps alongside clean
open-source 68k `.prc` starters while leaving proprietary PalmSource PIM
databases out, and verify every piece live.

![PumpkinOS Desktop Mode running inside Yore showing Command, EasyCalc, Preferences, and Vexed](./assets/pumpkin-palmos-wasm/desktop-launcher.png)

## Starting from upstream's Emscripten target

PumpkinOS already shipped an upstream `OSNAME=Emscripten` build target under
`src/emscripten/`, which meant `libpit`, `libpumpkin`, `libos`, `liblsdl2`, and
the `emupalmos` 68k core already compiled cleanly to WebAssembly without a
ground-up port. That upstream target, however, assumed it owned the whole browser
tab: it emitted `pumpkin.html` alongside `coi-serviceworker.js`, packed `vfs/`
into the binary with `--preload-file`, hardcoded `IDBFS` syncs inside `main.c`
and `libos.c`, and statically linked only `Launcher`.

Reshaping it for Yore's off-thread worker architecture (`emscripten-yore.patch`
and `patch-glue.mjs`) meant switching the link to a modular ES6 build
(`-sMODULARIZE=1 -sEXPORT_ES6=1`, bumping `PTHREAD_POOL_SIZE` to `8`), dropping
`--preload-file` and the baked-in `IDBFS` lifecycle so Yore can mount `VFSFS`
synchronously at `/vfs/app_storage` and `/vfs/app_card`, exporting `FS` and
`_pumpkin_request_finish()` for clean window teardown, routing `#canvas`
lookups to `Module['canvas']` inside the worker, and pinning 32-bit target vars
(`BITS=32`, `SYS_CPU=1`) in `src/common.mak` so cross-compiling on Apple Silicon
never falls through to host `uname -m` detection.

## Static linking around `dlopen`, APFS, and `LuaS`

On desktop Linux or macOS, PumpkinOS compiles each built-in app (`Launcher`,
`Preferences`, `Command`, and friends) into its own shared library embedded
inside a `.prc` database as a `dlib` resource, and loads it via `dlopen` at
launch time. Under Emscripten without dynamic linking, `pumpkin_launch_sub()`
only hardcoded `LauncherPilotMain` for `Launcher`. Trying to open `Preferences`
or `Command` would find no `dlib` — and worse, in `Command`'s case, it would
fall through to `DmGet1Resource('LuaS', 1)` and try to execute `command.lua`
inside the Lua script engine instead of running `Command`'s C shell.

The fix in `vendor/pumpkin/emscripten-yore.patch` takes three small steps:

1. **Resource-only `.prc` packaging (`STATIC=2`)** for `Preferences.prc` and
   `Command.prc`, alongside `BOOT.prc`, `Launcher.prc`, and `CompatDB.prc`.
2. **Compiling both apps directly into `libpumpkin.a`** with per-app `-I` rules
   (avoiding `resource.h` and object-name collisions like `deploy.wasm`),
   renaming their `PilotMain` entrypoints to `PreferencesPilotMain` and
   `CommandPilotMain` under `#if defined(EMSCRIPTEN)`.
3. **Creator dispatch before `LuaS`** inside `pumpkin_launch_sub()`, mapping
   `'lnch'`, `'Pref'`, and `'CmdP'` to their statically linked C entrypoints
   before the resource fallback runs.

Along the way, cloning PumpkinOS onto a case-insensitive macOS APFS volume
exposed two upstream filename collisions inside `src/compat/`
(`LGRM0005.dat` vs `LGrm0005.dat`, `STRT0005.dat` vs `strt0005.dat`), causing
unwanted binary diffs unless explicitly excluded from patch generation and
reset cleanly in `vendor/pumpkin/build.sh`.

Rebuilding Emscripten 7.0.0's threaded SDL2 port (`sdl2-mt`) also hit an
upstream SDL 2.32.10 bug: `SDL_emscriptenaudio.c` still called `EM_ASM_INT`
instead of `MAIN_THREAD_EM_ASM_INT` when opening the audio device from a
pthread. Patching that one call and rebuilding `libSDL2-mt.a` cleared audio
initialization.

![PumpkinOS Command shell accepting interactive commands in Desktop Mode](./assets/pumpkin-palmos-wasm/command-shell.png)

## One black rectangle and the Emscripten 7 async-poll deadlock

With the build green, `VFSFS` mounted at `/vfs/app_storage` and
`/vfs/app_card` (with WASI errno numbering and chunked SAB writes), and `sw.js`
serving `pumpkin.mjs` as a modularized ES6 worker, opening Pumpkin in Chromium
deployed every `.prc` into VFS — and then painted an empty `800×600` black canvas
with zero errors in the console.

Instrumenting `OffscreenCanvas` commits inside an isolated worker probe
established two facts immediately:

- `libsdl_video_setup()` committed **frame 1** (its initial `SDL_RenderClear`
  black rectangle) before entering Emscripten's `requestAnimationFrame` main loop.
- The very first `requestAnimationFrame` tick **entered and never returned**. No
  `abort()`, no exception — just silence inside WASM.

Wrapping `instantiateWasm` imports while that first RAF callback was on the stack
revealed the exact last calls before the freeze:

```text
clock_time_get ×20
_emscripten_receive_on_main_thread_js(18, ...)  // ___syscall_openat
_emscripten_receive_on_main_thread_js(10, ...)  // ___syscall_getdents64
_emscripten_receive_on_main_thread_js(26, ...)  // ___syscall_stat64
_emscripten_receive_on_main_thread_js(18, ...)  // ___syscall_openat
_emscripten_receive_on_main_thread_js(19, ...)  // ___syscall_poll  <-- deadlock
```

In Emscripten 7, `___syscall_poll` was rewritten to call `doPollAsync(fds, nfds,
timeout)`, which returns a **`Promise`**. Even when `doPollAsync` finishes on the
same turn, `__emscripten_receive_on_main_thread_js` unconditionally passes the
return value through `Promise.resolve(rtn).then(() =>
__emscripten_run_js_on_main_thread_done(...))`.

That turns proxied `poll()` into a classic ABBA deadlock:

- The background `Launcher` pthread calls `sys_select()` → `poll()`, blocking in
  `futex` while holding PumpkinOS's global `mutex`.
- The main worker's RAF callback enters `pumpkin_sys_event()`, calls
  `mutex_lock(mutex)` to composite tasks, and spins inside `_emscripten_yield()`
  processing incoming proxied syscalls while waiting for `Launcher` to release
  `mutex`.
- `___syscall_poll` runs on the main worker via `_emscripten_yield()`, but
  schedules `__emscripten_run_js_on_main_thread_done` on a **microtask** — which
  cannot execute until the RAF call stack unwinds!

`Launcher` holds `mutex` waiting for the microtask; the main worker holds the JS
stack waiting for `mutex`. Switching `___syscall_poll` back to `doPollSync` and
fast-pathing non-`Promise` return values synchronously inside
`vendor/pumpkin/patch-glue.mjs` broke the deadlock instantaneously: the next
test run painted all `480,000` pixels and sustained frame updates with zero
stalls.

One extra worker detail dropped out of that same trace: because `libsdl_video_setup()`
emits a blank clear commit before `EventLoop()` starts, `pumpkin-worker.ts`
waits for `commits >= 2` before posting `{ type: "ready" }` so the dark amber
boot splash stays up cleanly during cold VFS database deployment.

![EasyCalc 1.25 running through PumpkinOS's built-in Motorola 68k emulator](./assets/pumpkin-palmos-wasm/easycalc-68k.png)

## Desktop vs Handheld DIA, and testing every bundled 68k app

In PumpkinOS Desktop mode (`mode = 0`), left-clicking an uncovered background
window does not raise or deliver pen taps to it until it becomes `current_task` —
**right-click** raises a PalmOS window and **right-drag** moves it across the
blue Palm desktop. Switching via the Yore window title-bar command palette persists
to `yore-pumpkin-mode`, rebuilds `pumpkin.lua` with `mode = 2` and `dia = true`,
and resizes the retained window body from `800×600` to `320×544` with the
Graffiti 2 input area and hardware Silkscreen buttons along the bottom.

Running through every bundled app visually in Chromium also justified checking
them one by one rather than trusting Launcher icons:

- **Preferences** and **Command** (statically linked GPL v3 C apps) opened and
  responded cleanly, including keyboard input into Command's interactive Lua/C
  shell.
- **Vexed 2.2** (`vexed-hires.prc` + `Classic Levels.pdb`) and **EasyCalc 1.25**
  (`calc_en.prc` + `MathLib.prc`) booted cleanly under `emupalmos` and rendered
  crisp puzzle boards and scientific calculator keypads.
- **DiddleBug 2.90.d.5**, on the other hand, opened a blank frame and crashed
  on click with `Fatal Exception: trap 0xA21F WinGetFramesRectangle not mapped`.
  It was removed from the starter bundle (`vendor/pumpkin/prcs/apps/`,
  `build.sh`, `config.ts`, `SOURCE.md`, and `help.md`), and a clean VFS re-seed
  confirmed only verified apps ship out of the box.

![Handheld Mode at 320x544 with virtual Graffiti Dynamic Input Area and hardware buttons](./assets/pumpkin-palmos-wasm/handheld-dia.png)

## Lessons for the next Emscripten pthread port

- **Inspect the Emscripten glue when a threaded port freezes silently on frame 1.**
  Emscripten's generated `__emscripten_receive_on_main_thread_js` and
  `proxiedFunctionTable` evolve across compiler versions; turning a synchronous
  POSIX syscall into a `Promise` breaks any C code that waits on a thread hold
  while yielding on the main thread.
- **Test every `.prc` interactively, not just Launcher enumeration.** A 68k binary
  can extract, deploy into VFS, and display an icon cleanly while still hitting an
  unimplemented Palm OS trap as soon as its first form initializes.
- **Keep `VFSFS` and glue hacks orthogonal.** Mounting `/vfs/app_storage` and
  `/vfs/app_card` onto Yore's `appDataFolder("pumpkin")` via `SyncVfsClient`
  worked without app-specific filesystem shims, letting database writes survive
  clean shutdowns, mode switches, and relaunches immediately.
