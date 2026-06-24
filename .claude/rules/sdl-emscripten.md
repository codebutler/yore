# SDL/Emscripten apps — everything we've learned the hard way

Applies to any app that runs an emscripten-compiled SDL engine in a
cb-window (`js/apps/doom/`, `js/apps/scummvm/`, `js/apps/tic80/`;
shared helpers in `js/wasm-canvas.js`, `js/wasm-fs/`). Most of this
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
  possible: on `cb-window-geom-changed` (end of resize drag), set the
  canvas CSS size to the new body size and
  `window.dispatchEvent(new UIEvent("resize"))`. SDL may snap to a
  resolution the engine supports and re-asserts the result on the
  canvas (attrs *and* CSS), so mirror the engine's answer back onto
  stage + cb-window with a ResizeObserver on the canvas. No feedback
  loop as long as the push only runs on the user's pointerup and the
  observer only reacts to engine changes. Reference: scummvm
  `index.js` `boot()`.
- **Why external sizing used to be forbidden:** cb-windows carry a
  `.fade-in scale(0.98)` transform, so `getBoundingClientRect` returned
  fractional sizes and SDL spiraled into a mis-sized (even 0×0) window.
  `adaptShadowCanvas` (js/wasm-canvas.js) fixes this by reporting the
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
  runtime. `js/emscripten-slot.js` enforces this: each app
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
  `dropEngineEventListeners()` (js/wasm-canvas.js) → set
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
  `js/wasm-fs/` (`readVfsTree` → `writeTree`).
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
  reacts to browser resizes at all (`js/apps/doom/engine.js`). Valid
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

## The worker model — `js/wasm-worker/` (issue #278, epic #280)

Everything above is the **main-thread** model: the emscripten engine runs
on the UI thread, so a busy guest janks the desktop and a window drag
stutters the guest. `js/wasm-worker/` is the alternative: the engine wasm
runs in a **Web Worker**, the main thread only blits pixels and forwards
input. Mini vMac (`js/apps/machines/backends/minivmac.js`) is the first
consumer; the epic to move DOOM/ScummVM/TIC-80/v86 over is #280, and the
per-engine feasibility breakdown lives in
`docs/emulator-worker-migration-plan.md`. Read that before porting an engine.

### What the harness is — and is NOT

It is **not** a generic emscripten-SDL2 worker shim. It is built around a
**custom-compiled engine that calls a global `workerApi`** for every host
service. The worker (`emulator-worker.js`) installs
`self.workerApi = { InputBufferAddresses, getInputValue, blit, disks,
didOpenVideo, enqueueAudio, sleep, … }`, then
`const { default: emulator } = await import(engineUrl); emulator(module)`.
The engine glue is expected to *call back into* `workerApi` — which Mini vMac
does only because its `OSGLUESC.c` was patched to read
`InputBufferAddresses.*Addr` and call `workerApi.blit(...)`. A stock upstream
SDL2 build does **not** call `workerApi`; moving such an engine off-thread is
either a `-sPROXY_TO_PTHREAD` recompile (emscripten proxies SDL's DOM access,
no `workerApi` needed) or an Asyncify + manual-`workerApi` patch. Pick per
engine — see the migration plan.

### The contract (two SABs + an audio port)

`startEngine({ engineUrl, canvas, romBytes, diskBytes, maxW, maxH })` on the
host (`worker-host.js`) returns `{ pause, resume, reset, readDisk, destroy }`
and owns:

- **Control SAB** — an `Int32Array` with the named indices in `protocol.js`
  (`INPUT.*`): the input lock word (index 0), mouse/key/speed fields the
  engine polls, `frameReady` (worker→host new-frame flag), `screenW/H`, and
  `running` (1 while the loop is live). **The mouse/key fields are
  Mac-shaped today**: `keyCode` holds an `MKC_` Mac key code (`worker-host`
  `toMacKeyCode()` maps `KeyboardEvent.code` → MKC via `keymap.js`), and
  `reset()` writes `0x91` (MKC_Reset). Generalizing for a non-Mac engine
  means making the keymap and reset code engine-supplied — do that when the
  second consumer needs it, not speculatively.
- **Framebuffer SAB** — `maxW*maxH*4` RGBA bytes. The engine's `blit(ptr,len)`
  copies its ready RGBA buffer in and sets `frameReady`; the host's rAF
  `tick()` does `Atomics.exchange(frameReady, 0)` and `putImageData`. The
  blit assumes the C side already produced RGBA (Mini vMac's
  `CLUT_BWTo32bit`).
- **Audio MessagePort** — `createAudioBridge()` makes a port transferred into
  the worker; the worker posts `{type:'open',freq,…}` / `{type:'pcm',bytes}`
  and the bridge plays it on the main thread (audio context can't live in the
  worker).

### The input lock

All control-SAB writes are serialized by a spin lock at `INPUT.lock`
(`acquireLock`/`releaseLock` = `Atomics.compareExchange`/`store`). Host input
handlers wrap writes in `withLock(...)`; the engine reads a tick under the
same lock via `workerApi.acquireInputLock/releaseInputLock`. A write that
can't grab the lock is **dropped**, not queued — fine for mouse/key at input
rates. Never write a control field outside the lock.

### The rule that shapes the whole design: the worker can't answer messages after boot

The engine's main loop **parks the worker thread in `Atomics.wait`** between
ticks (`workerApi.sleep`), so after `boot()` the worker never returns to its
event loop and `postMessage` is never serviced. Consequences:

- Anything the host needs *back* from the guest after boot (disk image, save
  state, snapshot) must live in a **SAB the host reads directly** — there is
  no request/response. Mini vMac puts its single disk in `diskSAB`, so
  `readDisk()` / `saveState()` just `slice()` the live shared bytes, no
  round-trip. A message-based `readDisk` would hang, and since the window's
  close path awaits `saveState()`, closing the VM would hang too.
- This is **engine-class-specific.** v86 is plain JS+wasm and (when run in a
  worker) is event-driven, *not* parked in `Atomics.wait`, so it *can* answer
  a `postMessage` save-state request. Don't assume the Mini-vMac SAB-snapshot
  constraint applies to every engine — verify how the target engine's loop
  yields.

### `engineUrl` resolution gotcha

The worker resolves `import(engineUrl)` against **its own** module URL
(`js/wasm-worker/`), not the document. A relative or root-absolute path 404s
under the `/pc/` production base path. Resolve to a fully-qualified `href`
from the *calling adapter's* `import.meta.url` and pass that in — see the
`ENGINE_URL = new URL("../../../../vendor/minivmac/minivmac.mjs",
import.meta.url).href` comment in `minivmac.js` (four `../` from
`js/apps/machines/backends/`, vs three from `js/`).

### Teardown

`destroy()` stops the rAF blit loop, then **wakes the parked worker** before
terminating: `Atomics.store(running, 0); Atomics.notify(running)` so the
worker's `Atomics.wait` returns and it exits cleanly rather than being killed
mid-wait. Then it removes the host input listeners, stops the audio bridge,
and `worker.terminate()`. Unlike the main-thread engines there are no shared
classic-glue globals to reset — the worker is a fresh module-worker realm, so
the `ABORT`/`calledRun`/`JSEvents` teardown dance above does not apply.

### Verifying a worker-model engine

Playwright headless **cannot screenshot a 2D canvas** reliably — verify the
framebuffer via `getImageData` (or read the framebuffer SAB) rather than a
pixel screenshot. And test the actual point of the change: that the **desktop
stays responsive** while the guest is busy (sample main-thread long-tasks
during a window drag), not merely that the guest boots.
