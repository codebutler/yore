// Shadow-DOM canvas adapter for SDL2/Emscripten apps (#201, diagnosed
// in PR #196). Every wasm app whose canvas lives inside an isolated
// cb-window's shadow root needs the same two fixes:
//
//  1. emscripten's selector-based lookups (document.querySelector
//     ("#canvas") — SDL window sizing, pointer lock, fullscreen) can't
//     pierce the shadow. `specialHTMLTargets` is emscripten's override
//     map, consulted before querySelector — register the canvas there.
//     The map only exists once the glue script has run, so call this
//     AFTER the classic <script> loads (before main runs).
//
//  2. SDL sizes its window from getBoundingClientRect — which is
//     scaled by ancestor transforms. cb-windows carry a .fade-in
//     scale(0.98) (with a transition to 1), so SDL's CreateWindow
//     probe reads a fractional size, floors it, and spirals into a
//     0×0 window. Report the transform-free layout size instead;
//     left/top stay real for mouse coordinate mapping.

/** @param {HTMLCanvasElement} canvas */
export function adaptShadowCanvas(canvas) {
  const sht = /** @type {any} */ (globalThis).specialHTMLTargets;
  if (sht) sht["#canvas"] = canvas;
  const origRect = canvas.getBoundingClientRect.bind(canvas);
  canvas.getBoundingClientRect = () => {
    const r = origRect();
    return new DOMRect(r.x, r.y, canvas.offsetWidth, canvas.offsetHeight);
  };
}

// SDL2 pulls keyboard input off the focused canvas; any pointer
// activity on the cb-window's chrome (titlebar, body padding) steals
// focus and keys mysteriously stop working. Re-grab focus on pointer
// activity anywhere inside the window. `isLive` lets the app gate the
// handler off after teardown (the listener itself leaks harmlessly —
// the window is usually removed with the app).
/** @param {HTMLCanvasElement} canvas @param {{ isLive?: () => boolean }} [opts] */
export function installCanvasRefocus(canvas, { isLive = () => true } = {}) {
  // The canvas lives inside the cb-window's shadow root, so closest()
  // can't walk out directly — cross the boundary via the root's host.
  const canvasRoot = /** @type {any} */ (canvas.getRootNode());
  const win = (canvasRoot.host || canvas).closest("cb-window");
  if (!win) return;
  const refocus = () => {
    // document.activeElement only resolves to the shadow HOST; compare
    // against the canvas's own root so we don't endlessly refocus.
    if (isLive() && canvas.isConnected && canvasRoot.activeElement !== canvas) {
      canvas.focus({ preventScroll: true });
    }
  };
  win.addEventListener("pointerdown", refocus, true);
  win.addEventListener("focusin", refocus, true);
}

// Detach the SDL2/emscripten event listeners the running engine
// registered on window/document/canvas. The glue tracks them in its
// global `JSEvents` table and would normally flush them at process exit
// (`JSEvents.removeAllEventListeners` is pushed onto `__ATEXIT__`), but
// these engines never exit cleanly — we tear them down externally — so
// the window/document listeners leak (cloning the canvas only drops the
// canvas-side ones). A leaked listener keeps firing after teardown; once
// the NEXT classic-script engine reuses the shared globals, it calls the
// dead engine's funcref index against the new engine's wasm table →
// "WebAssembly.Table.get(): invalid address …". Call this from
// shutdownEngine while the engine still owns the globals (i.e. inside the
// `window.Module === m` guard, before Module is dropped).
export function dropEngineEventListeners() {
  try {
    /** @type {any} */ (globalThis).JSEvents?.removeAllEventListeners?.();
  } catch (e) {
    console.warn("[wasm-canvas] removeAllEventListeners failed:", e);
  }
}
