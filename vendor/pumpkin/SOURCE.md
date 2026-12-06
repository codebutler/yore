# Vendored binaries — provenance

Built by `vendor/pumpkin/build.sh` on 2026-12-06T14:48:29Z.

- Upstream: https://github.com/migueletto/PumpkinOS.git
- Ref:      e48e0202b8b564121c706d0b942aa9e2ae1d7a7a
- License:  GNU GPL v3 (`LICENSE`)
- Builder:  emcc (Emscripten gcc/clang-like replacement + linker emulating GNU ld) 7.0.0-git
- Patches:
  - `emscripten-yore.patch` — builds `pumpkin.mjs` + `pumpkin.wasm` as a modularized ES6 pthread build without `--preload-file` or `IDBFS` (Yore mounts persistent VFSFS at `/vfs/app_storage` and `/vfs/app_card`), statically links `Launcher`, `Preferences`, and `Command` with creator dispatch in `pumpkin_launch_sub`, and exports `_pumpkin_request_finish`.
  - `sdl2-audio-pthread.patch` — fixes Emscripten SDL2 `EM_ASM_INT` sample-rate read on pthreads.
  - `patch-glue.mjs` — redirects canvas target lookups to `Module.canvas`, guards dead-thread callback proxies, hooks `onExit` and `print`/`printErr`, forces Emscripten 7 `___syscall_poll` + synchronous proxied completion (avoiding the pthread mutex/microtask deadlock in `EventLoop`), and prepends `// @ts-nocheck`.

## Artifacts

- `pumpkin.mjs`  (231181 bytes)
- `pumpkin.wasm` (2245297 bytes)
- `prcs/system/` — `BOOT.prc`, `Launcher.prc`, `Preferences.prc`, `Command.prc`, `CompatDB.prc` (built from PumpkinOS GPL v3 sources; classic Palm PIM apps excluded due to PalmSource license)
- `prcs/apps/` — open-source 68k starter apps:
  - `vexed-hires.prc` + `Classic Levels.pdb` — Vexed 2.2 (GPL v2, `https://sourceforge.net/projects/vexed/files/vexed/2.2/vexed22.zip/download`)
  - `calc_en.prc` + `MathLib.prc` — EasyCalc 1.25 (GPL v2) + MathLib (LGPL) (`https://sourceforge.net/projects/easycalc/files/EasyCalc/1.25/EasyCalc-1.25.zip/download`)

## Reproduce

```sh
PUMPKINOS_REF=e48e0202b8b564121c706d0b942aa9e2ae1d7a7a bash vendor/pumpkin/build.sh
```
