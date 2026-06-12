# SDL/Emscripten apps — everything we've learned the hard way

Applies to any app that runs an emscripten-compiled SDL engine in a
cb-window (`js/apps/doom/`, `js/apps/scummvm/`; shared helpers in
`js/wasm-canvas.js`, `js/wasm-fs/`). Most of this was diagnosed in
PR #196/#201 (DOOM shadow-DOM port) and PR #209 (ScummVM display /
close-crash / resize). Read this BEFORE porting a new engine or
debugging one.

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

## Shadow DOM — the engine can't find anything

- emscripten's selector lookups (`document.querySelector("#canvas")` for
  sizing, pointer lock, fullscreen) can't pierce the shadow root.
  Register the canvas in `specialHTMLTargets` — that's
  `adaptShadowCanvas(canvas)`, which must run AFTER the glue script
  loads (the map doesn't exist before) and before `callMain`.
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
- **Only one classic-glue app owns the globals at a time.** Guard every
  global mutation with `window.Module === m`; if another emscripten app
  loaded its glue since, the globals are theirs. Two engines running
  concurrently share `Module`/`Browser`/`ABORT` and will trample each
  other — that's a known, unsolved limitation.
- Teardown checklist (scummvm/doom `shutdownEngine`): clear app timers →
  `pauseMainLoop` → final IDBFS flush → close the SDL audio context
  (`m.SDL2.audioContext`) → replace the canvas with a clone (drops
  SDL's canvas-side listeners) → remove the `<script>` → set
  `ABORT`/`calledRun` → delete `window.Module`. Engines can't be
  re-instantiated in place; relaunch loads everything fresh.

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
