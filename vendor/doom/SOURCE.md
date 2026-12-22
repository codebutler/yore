# Vendored binaries — provenance (OFF-THREAD build)

`doom.js` + `doom.wasm` are an **off-the-main-thread** build of
chocolate-doom-via-cloudflare/doom-wasm: the game simulation runs on a worker
pthread (emscripten `-sPROXY_TO_PTHREAD`) so a busy guest never janks the
desktop (issue #280). Built with `vendor/doom/build.sh`.

- Upstream: https://github.com/cloudflare/doom-wasm.git
- Commit: `65e0d3ae2ffa604155eebd96ed40da6567bd08f4` (pinned in `build.sh`)
- Builder:  emcc 3.1.69. Rebuilt 2026-12-22 with `vendor/prefix-map-clang.sh`, so
  the debug info and SDL's `__FILE__` strings no longer name the build machine;
  every function kept its length.
- Engine flags: `-sUSE_PTHREADS=1 -sPROXY_TO_PTHREAD=1 -sPTHREAD_POOL_SIZE=4
  -sMODULARIZE=1 -sEXPORT_NAME=createDoomModule -sSAFE_HEAP=0`,
  `EXPORTED_RUNTIME_METHODS` includes `PThread` (for teardown).

## Why these patches (vendor/doom/offthread-proxy.patch)

Applied to the doom-wasm source tree before building:

- **`configure.ac`** — the engine flags above (replaces the old single-thread
  `USE_PTHREADS=0`/`PROXY_TO_PTHREAD=0`, `SAFE_HEAP=1`), plus
  `--shell-file ../emshell.html` (MODULARIZE needs a custom HTML shell; we only
  consume the `.js`/`.wasm`, so `emshell.html` is a throwaway).
- **`src/i_video.c`** — `force_software_renderer` defaults to `true`. SDL2's
  *accelerated* renderer creates its GL context via EGL, whose emscripten
  `_eglCreateContext` unconditionally proxies to the main thread (can't use an
  OffscreenCanvas) — and we deliberately DON'T transfer the canvas. The software
  renderer instead blits via a 2D `putImageData` proxied to the main thread,
  where the (untransferred) canvas is valid; it reads the framebuffer from the
  shared (SAB) wasm heap the pthread wrote. (This config var is a chocolate-doom
  *extra*, stored in `websockets-doom.cfg`, not `default.cfg`, so a runtime cfg
  write wouldn't take — hence the source default.)
- **`src/doomtype.h`** — `typedef int boolean` (the enum form triggers an
  alignment fault under pthreads/SharedArrayBuffer + SAFE_HEAP), and C uses it
  unconditionally. Upstream picked `bool` whenever `<stdbool.h>` had been seen;
  emscripten 3.1.69's `<emscripten.h>` (`em_types.h`) includes it, so
  `g_game.c`/`d_main.c` compiled `boolean` as a 1-byte `bool` and every other
  file as a 4-byte `int`. `player_t` and `playeringame[]` then had two layouts
  and starting a new game crashed in `P_PlayerThink` (out-of-bounds read of
  `mo->subsector->sector`).

Plus a patch to the **emscripten SDL2 port** (not the doom-wasm tree;
`vendor/doom/sdl2-audio-pthread.patch`, applied by build.sh): SDL2's
`EMSCRIPTENAUDIO_OpenDevice` reads the AudioContext sample rate with a plain
`EM_ASM_INT` that runs on the worker pthread (no AudioContext there) and hangs
`I_InitSound`; made `MAIN_THREAD_EM_ASM_INT` like the rest of the audio path. So
**audio works** (SFX + OPL music, proxied to the main-thread AudioContext).

## Why the codemods (vendor/doom/patch-offthread-glue.mjs)

`build.sh` runs this on `doom.js` after emcc. Under MODULARIZE the glue
internals live inside the factory closure (not on `window`), so the fixes the
old main-thread build applied at runtime have to be baked in:

- Fake desktop size (`emscripten_get_screen_size`, the `innerWidth`/`innerHeight`
  EM_ASM thunks) → 1920×1080, and no-op the resize callback. A small/headless
  browser otherwise scales the game viewport to a quarter of the canvas.
- `findEventTarget("#canvas")` → return `Module.canvas`. SDL looks the canvas up
  by selector via `document.querySelector`, which can't see into the cb-window's
  shadow root; without this SDL can't size the canvas and renders in a corner.
- Teardown safety: a safe `__emscripten_thread_crashed` stub + don't re-throw
  worker teardown stragglers (they'd trip the desktop BSOD).

## Runtime notes

- Audio (SFX + OPL music) works via the SDL2 port patch above — no `-nosound`.
- The canvas id must be `"canvas"` (app template) so the offscreen/GL/selector
  paths align.

## Reproduce

```
# one-time: a fresh, writable emscripten cache. Its libraries are built through
# the same wrapper (an old cache keeps the paths it was built with), and the
# SDL2 port must be there before build.sh, which patches it:
export EM_CACHE=$HOME/.cache/doom-emcache EM_FROZEN_CACHE=0
mkdir -p "$EM_CACHE"
EM_COMPILER_WRAPPER=$PWD/vendor/prefix-map-clang.sh PREFIX_MAPS="$EM_CACHE=/emscripten/cache" \
  embuilder build sdl2-mt sdl2_net sdl2_mixer

# apply the source patches to a doom-wasm checkout at the commit above, build:
git -C <doom-wasm> apply vendor/doom/offthread-proxy.patch
DOOM_WASM_SRC=<doom-wasm> vendor/doom/build.sh   # runs the codemod automatically
```

Artifacts:
- doom.js   (MODULARIZE factory `createDoomModule`, codemods applied)
- doom.wasm (pthread-enabled)
- doom1.wad (shareware Episode 1 — id Software freely redistributable)

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs doom
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
