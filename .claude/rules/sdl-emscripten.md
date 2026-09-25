# SDL/Emscripten apps — everything we've learned the hard way

Applies to any app that runs an emscripten-compiled SDL engine in a
yore-window (`apps/doom/`, `apps/scummvm/`, `apps/tic80/`;
shared engine capability in `sdk/platform/engine-host.ts`, VFS helpers in
`sdk/lib/wasm-fs.ts`). Most of this
was diagnosed in PR #196/#201 (DOOM shadow-DOM port), PR #209 (ScummVM
display / close-crash / resize), and PR #205 (TIC-80 sizing / input /
relaunch). Read this BEFORE porting a new engine or debugging one.

## The two canvas sizing modes — pick deliberately

SDL2's emscripten video driver decides at `SDL_CreateWindow` time who
owns the canvas size, by probing: it sets the canvas attrs to 1×1 and
reads the CSS size back.

- **Attr-driven (no CSS `width`/`height` on the canvas).** SDL owns the
  size: it sets canvas attrs, layout follows attrs. The probe
  round-trips exactly. Use when the engine's resolution is fixed and
  the window should follow it.
- **External sizing (canvas HAS a CSS size at CreateWindow).** SDL
  adopts the CSS size as its window size — at creation AND again on
  every browser `resize` event (the glue registers a UI-event callback
  on `window`). This is what makes a user-resizable engine window
  possible: on the window handle's `onGeomSettled` (end of resize drag —
  `windowHandle(win)` from sdk/platform/window.ts; the old
  `yore-window-geom-changed` CustomEvent is deleted), set the
  canvas CSS size to the new body size and
  `window.dispatchEvent(new UIEvent("resize"))`. SDL may snap to a
  resolution the engine supports and re-asserts the result on the
  canvas (attrs *and* CSS), so mirror the engine's answer back onto
  stage + yore-window with a ResizeObserver on the canvas. No feedback
  loop as long as the push only runs on the user's pointerup and the
  observer only reacts to engine changes. Reference: scummvm
  `index.js` `boot()`.
- **Why external sizing used to be forbidden:** yore-windows carry a
  `.fade-in scale(0.98)` transform, so `getBoundingClientRect` returned
  fractional sizes and SDL spiraled into a mis-sized (even 0×0) window.
  `EngineHost`'s canvas adapter fixes this by reporting the
  transform-free `offsetWidth/offsetHeight`; with it installed,
  external sizing is safe. Don't use external sizing without it.
- HiDPI: SDL multiplies the backing store by `devicePixelRatio` in
  external mode (attrs = CSS × dpr). Display size stays CSS-driven;
  that's fine.
- **Old prebuilt glues can't external-size at dpr>1 — use once-only
  sizing.** TIC-80's official browser build (emscripten ~2023) wedges
  its renderer at a small stale size on ANY post-boot resize when
  `devicePixelRatio > 1`, unrecoverably — clean settled single
  resizes, same-size re-nudges, two-step resizes, and
  `adaptShadowCanvas`'s transform-free rects were all tried and none
  heal it (ScummVM's newer SDL build is fine). The working pattern
  (tic80 `engine.js`): dispatch ONE synthetic `resize` after the
  engine is interactive so SDL adopts the boot canvas size, then never
  again — window resize/maximize rescales only the canvas's CSS box
  (aspect-fit; nearest-neighbor looks fine on chunky pixels, and SDL
  mouse coords already scale by the CSS rect). Test resize behavior
  at `deviceScaleFactor: 2` — dpr 1 hides this entire bug class.
- Engines that poll a HELD-KEY state array once per frame (TIC-80's
  `platform.keyboard.state`) never see Playwright's `press()` — its
  keydown+keyup land within one frame. Hold keys across frames in
  tests (`down` → ~100ms → `up`). Synthetic KeyboardEvents from app
  code additionally need `composed: true` (constructed events default
  to non-composed and never escape the shadow root) and a VALID
  `code`/`keyCode` pair per character — an unmappable pair resolves to
  a random SDL key (tic80's `typeCommand`).

## Shadow DOM — the engine can't find anything

- emscripten's selector lookups (`document.querySelector("#canvas")` for
  sizing, pointer lock, fullscreen) can't pierce the shadow root.
  Register the canvas in `specialHTMLTargets` — that's
  `adaptShadowCanvas(canvas)`, which must run AFTER the glue script
  loads (the map doesn't exist before) and before `callMain`.
- **Also register the BARE element id.** The glue's
  `getCanvasElementSize` round-trips through `target.id` (no `#`), so
  a canvas id'd `tic80-canvas` needs `specialHTMLTargets["tic80-canvas"]`
  too — otherwise the lookup falls through to
  `querySelector("tic80-canvas")`, a tag selector matching nothing
  (tic80 `engine.js` registers `#canvas`, `#<id>`, `<id>`, `canvas`).
- **App-specific EM_JS/EM_ASM helpers bypass `specialHTMLTargets`.**
  ScummVM's own `toggleFullscreen` / `autoResumeAudioContext` do
  `document.getElementById("canvas")` → null inside a shadow root → a
  TypeError *after* SDL already resized (ScummVM's fullscreen enable
  sized the window to the whole viewport first — "display cut off").
  Fix: shim `document.getElementById` for that one id while the engine
  is alive, restore at teardown (scummvm `engine.js`
  `installCanvasIdShim`). Grep the vendored glue for
  `getElementById` / `querySelector` before assuming the adapter covers
  everything.
- SDL pulls keyboard input off the focused canvas; window-chrome clicks
  steal focus. `installCanvasRefocus(canvas, { isLive })` re-grabs it.

## Classic-script globals — teardown and relaunch

The glue is a classic (non-module) `<script>`: every top-level `var`
is a window property, shared by ALL emscripten apps. Consequences:

- **Stale timers crash after teardown.** Engines schedule timers via
  `Browser.safeSetTimeout`; a timer that fires after you
  `delete window.Module` throws `ReferenceError: Module is not defined`
  from `dynCallLegacy`. `callUserCallback` gates on the glue's global
  `ABORT` — set `window.ABORT = true` during shutdown (guarded by
  `window.Module === yourModule`, see below) before deleting Module.
- **`var x;` with no initializer survives script re-eval.** The glue's
  `var calledRun;` keeps the old instance's `true`, so on relaunch
  `doRun()` bails and the runtime never initializes ("wasm runtime
  never initialized" after open → quit → open). Reset
  `window.calledRun = false` at shutdown. Initialized vars
  (`var ABORT=false`) reset themselves on re-eval.
- **`unwind` escapes through async callbacks → BSOD.** Emscripten
  exits `main` by throwing the literal string `"unwind"`; thrown
  synchronously it's caught by `callMain`, but when the main loop
  starts from inside an async callback (TIC-80 boots from its IDBFS
  `FS.syncfs(true)` completion) nothing upstream catches it and it
  lands on `window.onerror` — the desktop's global error handler
  shows a BSOD over a perfectly healthy engine. If you wrap such a
  callback, swallow `e !== "unwind"` exactly like `callMain` does
  (tic80 `engine.js` syncfs hook).
- **Only one classic-glue app owns the globals at a time.** Guard every
  global mutation with `window.Module === m`; if another emscripten app
  loaded its glue since, the globals are theirs. Two engines running
  concurrently share `Module`/`Browser`/`ABORT`/`JSEvents` and trample
  each other — so DOOM, ScummVM, and TIC-80 are mutually exclusive at
  runtime. `sdk/lib/emscripten/internal/emscripten-slot.ts` enforces this: each app
  `acquireSlot(id, label)` synchronously at its boot entry (before any
  await), and a busy slot throws `EngineBusyError` → the app shows a
  "quit X first" dialog instead of booting a second engine on top of the
  first (which crashed with `querySelector: The provided selector is
  empty` — the new glue's `findEventTarget` reading the old engine's
  heap). `releaseSlot(id)` runs at teardown + on any boot that bails.
- Teardown checklist (scummvm/doom/tic80 `shutdownEngine`): clear app
  timers → `pauseMainLoop` → final IDBFS flush → close the SDL audio
  context (`m.SDL2.audioContext`) → replace the canvas with a clone
  (drops SDL's canvas-side listeners) → remove the `<script>` →
  `EngineHost.teardown()` drops the tracked listener set → set
  `ABORT`/`calledRun` → delete `window.Module`. Engines can't be
  re-instantiated in place; relaunch loads everything fresh.
- **The window/document SDL listeners DON'T leak harmlessly — drop them.**
  Cloning the canvas only removes canvas-side listeners; SDL also
  registers window/document handlers (resize, focus, keyboard) tracked
  in the glue's global `JSEvents` table. That table is flushed at
  `__ATEXIT__` normally, but these engines never exit cleanly, so the
  listeners survive teardown and keep firing. Once the NEXT classic-glue
  engine reuses the shared globals, a leaked listener calls the dead
  engine's funcref index against the new engine's wasm table →
  `WebAssembly.Table.get(): invalid address …`. `dropEngineEventListeners`
  calls `JSEvents.removeAllEventListeners()` while the engine still owns
  the globals (inside the `window.Module === m` guard).

## Boot patterns

- The upstream `--pre-js` usually clobbers `Module.arguments` (e.g.
  from `location.hash`) — boot with `noInitialRun: true` and call
  `Module.callMain(args)` yourself (`-sEXPORTED_RUNTIME_METHODS=FS,callMain`).
- Preload game/data files by fetching up front and writing into MEMFS
  in `preRun` (`FS.createDataFile`); user VFS files go through
  `sdk/lib/wasm-fs.ts` (`readVfsTree` → `writeTree`).
- Persistent state: mount IDBFS in `preRun`, hold the runtime with
  `addRunDependency` until `FS.syncfs(true, …)` restores, and do
  first-run seeding *inside* that callback so existing state wins.
  Flush with `syncfs(false)` on a timer + at shutdown.
- **Sanitize restored config that can't work in this environment.**
  A persisted `fullscreen=true` boots with no user gesture — the
  Fullscreen API can never engage, and the engine instead sizes its
  window to the whole viewport. Strip it at restore (scummvm does);
  in-session fullscreen toggles are fine (real click = gesture).
- Engine self-exit (quit menu) unwinds through the glue's `quit_`,
  which the glue takes from `Module.quit` if provided — hook it to
  `quitApp("<id>")` (rethrow `toThrow` so the main loop still unwinds)
  or the window sits frozen after the engine dies.

## Browser-window coupling

- Engines may read `window.innerWidth/innerHeight` via EM_ASM as the
  "desktop resolution" (ScummVM sizes its launcher from it — there is
  no fixed 640×480 to rely on; never hard-code the stage to the
  engine's "default" size, track the canvas instead).
- DOOM takes the opposite approach to resize coupling: it no-ops
  `wasmImports.emscripten_set_resize_callback_on_thread` so SDL never
  reacts to browser resizes at all (baked into the glue by `vendor/doom/patch-offthread-glue.mjs`). Valid
  when the window must be fixed; ScummVM's external-sizing wiring is
  the pattern when it shouldn't.

## Debugging tips

- The wasm only imports glue functions it actually uses — grep the
  vendored `<engine>.js` to learn behavior: `getElementById`,
  `register…EventCallback` (what DOM events SDL listens to),
  `ASM_CONSTS` entries (the engine's own JS one-liners), `quit_=`,
  `var ABORT`, `safeSetTimeout`.
- A stack trace pointing into `dynCallLegacy`/`callUserCallback` =
  a stale scheduled callback from a torn-down instance.
- Headless Playwright boots these engines fine (`--no-sandbox`); drive
  via the app registry and screenshot the canvas. WebGL warnings about
  `GL_CLOSE_PATH_NV` / ReadPixels stalls are noise.

## Off-thread (worker) model — running the engine on a pthread (#280)

Move the engine's game loop OFF the main thread so a busy guest never
janks the desktop. The reference implementation is **DOOM**
(`apps/doom/`, `vendor/doom/`); **ScummVM gets the identical recipe**.
This is the hard-won contract — read it before porting a second engine.

### The architecture (and the wall it avoids)

Build with emscripten `-sPROXY_TO_PTHREAD`: `main()` (the game loop)
runs on a worker pthread; the main thread only handles proxied DOM/GL.
The trap is **rendering**:

- SDL2's *accelerated* (WebGL) renderer creates its GL context via EGL,
  and emscripten's `_eglCreateContext` is **hardcoded to proxy to the
  main thread** when called from a pthread — it can't use an
  OffscreenCanvas. If you DO transfer the canvas (OffscreenCanvas), the
  proxied `getContext` then runs on the main thread where the canvas was
  transferred away → `getContext on a canvas that has transferred its
  control to offscreen`.
- So **force SDL's *software* renderer + do NOT transfer the canvas**
  (no `OFFSCREENCANVAS_SUPPORT`). The software renderer blits via a 2D
  `putImageData` EM_ASM proxied to the main thread, where the
  (untransferred) canvas is valid; it reads the framebuffer from the
  **shared (SAB) wasm heap** the pthread wrote. Net result: game sim on
  the pthread, a cheap blit on main (~20ms worst rAF gap for DOOM).
- Without offscreen the *accelerated* renderer can't make a GL context
  on the pthread (`GLctx undefined → createShader`), which is why
  software rendering is mandatory, not optional.

### Build with -sMODULARIZE (required for relaunch)

The classic-script glue puts everything on `window` (HEAP, `Module`,
`SDL2`, `class HandleAllocator`). Re-evaluating it for a second launch
**collides with the first instance's still-terminating pthread workers
→ black screen + BSOD**. Build with `-sMODULARIZE=1
-sEXPORT_NAME=createEngineModule` (needs a throwaway `--shell-file`
since the build emits `.html`) so each launch is an isolated factory
call. App side: load the factory script once, `await
createEngineModule(moduleConfig)` per launch; teardown is per-instance
(export `PThread` and call `m.PThread.terminateAllThreads()` on quit —
otherwise the old game keeps simulating on its worker).

### Source patches (engine tree; capture as a .patch)

- `configure.ac` / build flags: `USE_PTHREADS=1 PROXY_TO_PTHREAD=1
  PTHREAD_POOL_SIZE=4 MODULARIZE=1 SAFE_HEAP=0`, export `PThread`.
- Force the software renderer (DOOM: `force_software_renderer = true`
  default in `i_video.c` — it's a chocolate-doom *extra* config var, so
  a runtime cfg write to `default.cfg` is the wrong file).
- `typedef int boolean` (or equivalent): an enum boolean faults under
  pthreads/SharedArrayBuffer + SAFE_HEAP.

### Post-build glue codemods (MODULARIZE hides the globals)

Under MODULARIZE the glue internals live in the factory closure, NOT on
`window`, so the fixes the main-thread build applied at runtime must be
**baked into the emitted `.js`** by a post-build script (DOOM:
`vendor/doom/patch-offthread-glue.mjs`, run by `build.sh`):

- **Fake desktop size** — `emscripten_get_screen_size` + the
  `window.innerWidth/innerHeight` EM_ASM thunks → a large fixed size,
  and no-op the resize callback. Otherwise SDL clamps the game viewport
  to a corner quarter of the canvas.
- **Shadow-DOM canvas lookup** — `findEventTarget("#canvas")` →
  `Module.canvas`. SDL resolves the canvas with `document.querySelector`,
  which can't see into the yore-window's shadow root, so it can't size the
  canvas (→ also renders quarter-size). The app's canvas id must be
  exactly `"canvas"`.
- **Teardown safety** — make `__emscripten_thread_crashed` a no-op when
  `wasmExports` is gone, and don't re-throw worker teardown stragglers
  (they reach the worker's onerror → desktop BSOD). Belt-and-suspenders:
  a capture-phase error swallow scoped to the teardown window
  (`suppressEngineTeardownErrors` in DOOM's `engine.js`).

### Audio — one SDL2 port bug

SDL2's emscripten audio creates its `AudioContext` via
`MAIN_THREAD_EM_ASM` (proxied to main — workers have no AudioContext),
BUT `EMSCRIPTENAUDIO_OpenDevice`'s sample-rate read is a plain
`EM_ASM_INT` that runs on the pthread (where `Module.SDL2.audioContext`
is undefined), corrupting `spec.freq` and **hanging `I_InitSound`**.
One-line fix → `MAIN_THREAD_EM_ASM_INT`
(`vendor/doom/sdl2-audio-pthread.patch`). The port source is in the
emscripten cache (`$EM_CACHE/ports/sdl2/SDL-release-*/src/audio/
emscripten/SDL_emscriptenaudio.c`); patch it and `rm` the built
`libSDL2-mt.a` to force a rebuild (`build.sh` does this).

### Netplay / WebSocket — no change needed

emscripten's websocket library is already pthread-aware:
`_emscripten_websocket_new` / `_send_binary` proxy to the main thread
and callbacks route back per-thread, so `new WebSocket` runs on main
where a `globalThis.WebSocket` polyfill (DOOM's `net.js` → Trystero)
lives. (Verify P2P on a deploy — no relays in the sandbox.)

### Build environment

The system emscripten cache is `FROZEN_CACHE = True` + root-owned, so
port builds (SDL2 etc.) fail. Copy it and unfreeze:
`cp -a /usr/share/emscripten/cache /tmp/emcache; export
EM_CACHE=/tmp/emcache EM_FROZEN_CACHE=0`. emcc 3.1.69 here vs the
3.1.74 the old artifacts used — minor, builds fine.
