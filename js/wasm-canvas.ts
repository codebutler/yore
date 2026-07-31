// Shadow-DOM canvas adapter for SDL2/Emscripten apps (#201, diagnosed
// in PR #196). Every wasm app whose canvas lives inside an isolated
// yore-window's shadow root needs the same two fixes:
//
//  1. emscripten's selector-based lookups (document.querySelector
//     ("#canvas") — SDL window sizing, pointer lock, fullscreen) can't
//     pierce the shadow. `specialHTMLTargets` is emscripten's override
//     map, consulted before querySelector — register the canvas there.
//     The map only exists once the glue script has run, so call this
//     AFTER the classic <script> loads (before main runs).
//
//  2. SDL sizes its window from getBoundingClientRect — which is
//     scaled by ancestor transforms. yore-windows carry a .fade-in
//     scale(0.98) (with a transition to 1), so SDL's CreateWindow
//     probe reads a fractional size, floors it, and spirals into a
//     0×0 window. Report the transform-free layout size instead;
//     left/top stay real for mouse coordinate mapping.

import { WINDOW_SEL } from "./window-manager/window-el.ts";
import type { EmscriptenJSEvents } from "./emscripten-types.ts";

// Classic-script emscripten glues (DOOM/ScummVM/TIC-80) land their globals
// directly on `window` (see js/emscripten-slot.ts) — this is the subset this
// module reaches into.
interface WasmGlueWindowGlobals {
  specialHTMLTargets?: Record<string, HTMLElement>;
  wasmImports?: Record<string, unknown>;
  UTF8ToString?: (ptr: number) => string;
  JSEvents?: EmscriptenJSEvents;
}

// A `.yore-window` element found via closest(WINDOW_SEL) — setTitle is a JS
// expando the window manager attaches (js/window-manager/window-surface.ts),
// not a standard DOM property, so this is the local view of that contract.
interface TitledWindowEl extends Element {
  setTitle(label: string): void;
}

/** @param {HTMLCanvasElement} canvas */
export function adaptShadowCanvas(canvas: HTMLCanvasElement) {
  const sht = (window as unknown as WasmGlueWindowGlobals).specialHTMLTargets;
  if (sht) sht["#canvas"] = canvas;
  const origRect = canvas.getBoundingClientRect.bind(canvas);
  canvas.getBoundingClientRect = () => {
    const r = origRect();
    return new DOMRect(r.x, r.y, canvas.offsetWidth, canvas.offsetHeight);
  };
}

// SDL2 pulls keyboard input off the focused canvas; any pointer
// activity on the yore-window's chrome (titlebar, body padding) steals
// focus and keys mysteriously stop working. Re-grab focus on pointer
// activity anywhere inside the window. `isLive` lets the app gate the
// handler off after teardown (the listener itself leaks harmlessly —
// the window is usually removed with the app).
/** @param {HTMLCanvasElement} canvas @param {{ isLive?: () => boolean }} [opts] */
export function installCanvasRefocus(
  canvas: HTMLCanvasElement,
  { isLive = () => true }: { isLive?: () => boolean } = {},
) {
  // The canvas lives inside the yore-window's shadow root, so closest()
  // can't walk out directly — cross the boundary via the root's host.
  const canvasRoot = canvas.getRootNode() as ShadowRoot | Document;
  const rootHost = "host" in canvasRoot ? canvasRoot.host : null;
  const win = ((rootHost as Element | null) || canvas).closest(WINDOW_SEL);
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

// SDL2's emscripten_set_window_title import (SDL_SetWindowTitle, which
// engines like ScummVM/DOOM call as they switch games/levels) defaults
// to clobbering the BROWSER tab's document.title — wrong in a
// desktop-in-a-page, where the window's own titlebar should reflect the
// engine state instead. Re-point the import at the host yore-window's
// setTitle. Call AFTER the classic glue <script> loads (the global
// `wasmImports` import table + `UTF8ToString` decoder exist then) and
// BEFORE main runs, so the patched function is the one captured into the
// wasm import object.
//
// `format` maps the raw engine title to the displayed title (e.g. to
// keep an app-name prefix); return a falsy value to ignore an update.
//
// The import KEY is build-specific: an unminified glue (DOOM) names it
// `emscripten_set_window_title`, but a minified one (ScummVM, TIC-80)
// exposes a two-letter alias (`Te`) — so we locate the entry by its
// function body (`document.title`) rather than by name. Note this only
// takes effect if it runs BEFORE the wasm captures its import table at
// instantiation; call it right after the glue <script> loads.
/**
 * @param {HTMLCanvasElement} canvas
 * @param {{ format?: (title: string) => string }} [opts]
 */
export function routeWindowTitle(
  canvas: HTMLCanvasElement,
  { format = (t) => t }: { format?: (title: string) => string } = {},
) {
  const g = window as unknown as WasmGlueWindowGlobals;
  const imports = g.wasmImports;
  const utf8ToString = g.UTF8ToString;
  if (!imports || typeof utf8ToString !== "function") {
    console.warn("[wasm-canvas] routeWindowTitle: glue not loaded — title not routed");
    return;
  }
  const canvasRoot = canvas.getRootNode() as ShadowRoot | Document;
  const rootHost = "host" in canvasRoot ? canvasRoot.host : null;
  const win = ((rootHost as Element | null) || canvas).closest(WINDOW_SEL) as TitledWindowEl | null;
  if (!win) return;
  const route = (ptr: number) => {
    const title = format(utf8ToString(ptr));
    if (title) win.setTitle(title);
  };
  let patched = false;
  for (const key of Object.keys(imports)) {
    const fn = imports[key];
    if (typeof fn === "function" && /document\.title/.test(Function.prototype.toString.call(fn))) {
      imports[key] = route;
      patched = true;
    }
  }
  if (!patched) {
    console.warn("[wasm-canvas] routeWindowTitle: set_window_title import not found");
  }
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
    (window as unknown as WasmGlueWindowGlobals).JSEvents?.removeAllEventListeners?.();
  } catch (e) {
    console.warn("[wasm-canvas] removeAllEventListeners failed:", e);
  }
}
