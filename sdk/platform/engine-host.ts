// sdk/platform/engine-host.ts — the emscripten/SDL engine capability
// (#627 Phase 3 §3). DOOM is the first consumer; ScummVM/TIC-80/DOSBox/
// tuxracer/classicube/wasm4/wine and the machines emulator screens are
// meant to land on this same host in later PRs.
//
// The binding constraint (proven twice already, see the sdl-emscripten
// rules doc): an emscripten/SDL engine owns its canvas ELEMENT — the glue
// calls `getContext` itself, sizes via attrs/CSS probing, resolves the
// element through `specialHTMLTargets`/`getElementById`, and a worker-blit
// engine's host needs a real 2d context for SAB frame delivery. So
// `EngineHost` is the ONE capability that hands a real `<canvas>` to
// third-party (vendored) code — INSIDE platform. Nothing above this file
// ever sees the element; a program gets an opaque `EngineBridge` back from
// `boot()` and casts its `instance` field with its OWN structural interface
// (never `any`) to read engine-specific fields.
//
// This module absorbs:
//   - the DOM half of `js/wasm-canvas.ts` (adaptShadowCanvas,
//     installCanvasRefocus, routeWindowTitle, dropEngineEventListeners) —
//     those stay in wasm-canvas.ts for the not-yet-ported engines
//     (ScummVM/TIC-80) that still call them directly as a classic DOM
//     driver; this file re-implements the same fixes as EngineHost methods
//     so a *ported* (nodom) engine app never touches wasm-canvas.ts (which
//     is DOM-typed) at all.
//   - the DOM half of DOOM's old `engine.ts`/`doom-window.ts` (canvas
//     creation/attrs/contextmenu, the boot-time focus grab + refocus
//     guard, the teardown choreography: pauseMainLoop, PThread hook,
//     audio-context close, canvas clone/replace, JSEvents drop,
//     ABORT/calledRun/script removal for classic-script builds).
//
// Every trap-fix this file encodes is documented in prose in
// .claude/rules/sdl-emscripten.md — read that FIRST if something here looks
// arbitrary.

import { type Dispose } from "./dom.ts";
import { windowHandle } from "./window.ts";

// The window-manager's `.yore-window` selector (js/window-manager/window-el.ts's
// `WINDOW_SEL`) — inlined as a literal rather than imported so
// `sdk/platform/` doesn't take a dependency on `js/` (platform currently
// imports only from within itself). Keep in sync if the window frame's class
// ever changes.
const TK_WINDOW_SEL = ".yore-window";

// A `.yore-window` element carries a `setTitle` JS expando (window-surface.ts),
// not a standard DOM property — the local view engine-host needs of it.
interface TitledWindowEl extends Element {
  setTitle(label: string): void;
}

/** The three canvas sizing modes an emscripten/SDL2 video driver can be
 *  built for — see the sdl-emscripten rules doc's "two canvas sizing modes"
 *  section (a third, "once-then-css", covers old prebuilt glues that can't
 *  external-size at dpr>1, e.g. TIC-80's official build).
 *   - "attr-driven": no CSS width/height on the canvas: SDL reads the
 *     `size` attrs at CreateWindow time and owns the size from then on. Use
 *     for a fixed-resolution engine window (DOOM: 640×480, `-2` + aspect
 *     correction, its patched glue no-ops the resize callback so SDL never
 *     re-probes).
 *   - "external": the canvas HAS a CSS size; SDL adopts it at creation and
 *     again on every browser `resize` — the user-resizable-window shape.
 *   - "once-then-css": dispatch ONE synthetic resize right after boot so
 *     SDL adopts the initial size, then only ever rescale the canvas's CSS
 *     box afterward (aspect-fit) — never dispatch `resize` again.
 */
export type EngineSizingMode = "attr-driven" | "external" | "once-then-css";

export interface EngineHostOpts {
  /** The `<canvas>` element id the glue resolves it by. For a
   *  PROXY_TO_PTHREAD/MODULARIZE off-thread build this MUST be the literal
   *  `"canvas"` the patched glue codemod hardcodes (see the rules doc's
   *  off-thread section). */
  canvasId: string;
  sizing: EngineSizingMode;
  /** The stage box — already built + styled by the program (its own plain
   *  `document.createElement`-built container) — the host appends its `<canvas>` into. */
  attach: HTMLElement;
  /** Intrinsic backing-store size for "attr-driven" sizing: sets the
   *  canvas's `width`/`height` ATTRIBUTES (not CSS) once, at construction. */
  size?: { width: number; height: number };
  tabIndex?: number;
  contextMenu?: "suppress";
  /** Fires when the engine re-asserts a size ("external"/"once-then-css"
   *  modes only) — the window frame follows. */
  onGeom?(w: number, h: number): void;
  /** "external" sizing only: keep the stage box (`attach`) — and, unless
   *  `resizeWindow` is false, the owning yore-window frame too — "snug"
   *  around the canvas in BOTH resize directions (ScummVM is the first real
   *  consumer; see the sdl-emscripten rules doc's "two canvas sizing modes"
   *  section):
   *    - user resize (the window handle's `onGeomSettled`): the canvas +
   *      stage CSS size follow the window's own content box (`windowBorder`
   *      is the chrome's non-content pixels — border × 2, titlebar + borders).
   *    - engine resize (the canvas's OWN rendered size changes, e.g. the
   *      engine adopts a different resolution): the stage — and the
   *      yore-window frame, unless `resizeWindow` is false (the mobile
   *      case) — follow the canvas.
   *  Both directions are skipped below `minWidth`/`minHeight`; the engine-
   *  resize direction is ALSO skipped while `document.fullscreenElement` is
   *  set (the canvas overlays the page then — resizing chrome around it is
   *  meaningless — see the rules doc's "Skip while fullscreened" note).
   *  `readyGate`, if given, gates the USER-resize direction only — while it
   *  returns false (a loading/empty/error placeholder is showing) a drag
   *  doesn't restyle the not-yet-visible canvas. */
  fitToCanvas?: {
    minWidth: number;
    minHeight: number;
    windowBorder: { width: number; height: number };
    resizeWindow: boolean;
    readyGate?(): boolean;
  };
  /** Extra DOM ids the engine resolves via `document.getElementById` beyond
   *  the canvas itself, keyed by the id string the glue looks it up with —
   *  an `HTMLElement` the program already built (a HUD span/canvas) and appended
   *  under `attach` itself. Shimmed alongside the canvas id by
   *  `ensureCanvasWiring()` and restored together at `teardown()` (TuxRacer.js
   *  resolves EIGHT ids this way: the canvas plus seven HUD elements — see
   *  the sdl-emscripten rules doc's shadow-DOM section for why the shim is
   *  needed at all). */
  extraIds?: Record<string, HTMLElement>;
}

/** Opaque resolved-Module handle from `EngineHost.boot()`. A program casts
 *  `.instance` with its own structural interface (never `any`) to read
 *  engine-specific fields (DOOM's `SDL2.audioContext`/`PThread`) — the same
 *  posture as `.hostEl()`'s opaque element handout. */
export interface EngineBridge {
  readonly instance: unknown;
}

export interface EngineBootOpts {
  /** The glue script URL — omit only if the glue is already loaded by some
   *  other means, or `mode` is "self-managed" (no glue script to load). */
  scriptUrl?: string;
  /** Module config VALUES from the program: `arguments`, `locateFile`,
   *  `preRun`, `print`/`printErr`, etc. — plain data/functions, no DOM.
   *  `EngineHost` mutates this SAME object in place to inject `canvas`
   *  before handing it to the glue, so a `preRun` closure that captured
   *  this reference sees the runtime-attached `FS` too (mirrors how the
   *  glue itself mutates the config object it's given). Ignored (and
   *  optional) for "self-managed" mode — there's no Module object to
   *  inject `canvas` into. */
  moduleConfig?: Record<string, unknown>;
  /** "classic": a non-module `<script>` whose `Module` resolves via the
   *  window global convention. "modularize": `-sMODULARIZE` factory
   *  (`window[factoryName](config) -> Promise<Module>`), required for any
   *  off-thread (PROXY_TO_PTHREAD) build so relaunch gets a fresh,
   *  scope-isolated instance (see the rules doc's off-thread section).
   *  "self-managed": the program resolves its OWN engine module (TuxRacer.js
   *  is a plain ES module the driver `import()`s itself; it calls
   *  `document.getElementById`/`canvas.getContext` directly and never
   *  receives a `Module.canvas` injection) but still wants this host's
   *  shared DOM wiring — the getElementById/specialHTMLTargets shim (canvas
   *  id + `extraIds`), the canvas-rect adapter, and the boot-time focus grab
   *  + refocus guard. `boot()` skips script loading entirely and resolves
   *  with `EngineBridge.instance` left `null`. */
  mode: "classic" | "modularize" | "self-managed";
  /** Window-global factory name for a MODULARIZE build (DOOM:
   *  "createDoomModule"). Required when `mode` is "modularize". */
  factoryName?: string;
  /** SDL_SetWindowTitle → the yore-window titlebar (was wasm-canvas.ts's
   *  `routeWindowTitle`). Omit to leave the browser tab title alone. */
  windowTitle?: { format?(title: string): string };
}

/** The host-owned 2D surface for a WORKER-BLIT engine (machines' guest
 *  screens): the 2d context stays inside platform; the program pushes
 *  decoded frames in. Distinct from `boot()` — a glue-managed engine (DOOM)
 *  never calls this, since the glue itself calls `getContext` on the same
 *  canvas (see the module header's binding constraint). */
export interface BlitTarget {
  putImageData(data: ImageData, x: number, y: number): void;
  width(): number;
  height(): number;
}

export interface EngineTeardownOpts {
  /** Engine-specific pre-teardown step (DOOM: `PThread.terminateAllThreads()`
   *  for the off-thread pthread pool) — runs first, INSIDE the error-
   *  suppression window below, wrapped in try/catch by the host. */
  beforeTeardown?(): void;
  /** Filename/stack substring for the belt-and-suspenders async-teardown
   *  error swallow (DOOM: "doom.js" — see the rules doc's "unwind escapes
   *  through async callbacks" + off-thread PThread-straggler notes). Omit
   *  to skip installing the swallow. */
  suppressErrorsMatching?: string;
  /** How long to keep swallowing matched errors, ms. Default 2500. */
  suppressErrorsMs?: number;
}

export interface EngineHost {
  boot(opts: EngineBootOpts): Promise<EngineBridge>;
  /** For a WORKER-HOSTED engine (ScummVM: rendering runs entirely off-
   *  thread over a transferred `OffscreenCanvas`, never through a glue-
   *  managed `boot()`): perform the same canvas wiring `boot()` does
   *  (specialHTMLTargets/getElementById registration, the transform-free
   *  getBoundingClientRect adapter — see the module header's binding
   *  constraint) and hand back an `OffscreenCanvas` via
   *  `transferControlToOffscreen()`. The canvas element can never be
   *  un-transferred — that's exactly why `teardown()`'s clone/replace step
   *  exists: it hands the NEXT launch a fresh, untransferred canvas. Does
   *  NOT grab focus (the worker's own readiness is asynchronous and unknown
   *  to the host) — call `focus()` + `installRefocusGuard()` once the
   *  engine signals it's actually interactive. */
  transferToWorker(): OffscreenCanvas;
  /** Install the ongoing refocus guard (pointerdown/mousedown/focusin
   *  anywhere in the owning yore-window re-grabs focus into the canvas).
   *  `boot()` installs this itself for a glue-managed engine; a
   *  worker-hosted engine (`transferToWorker()`) calls it explicitly once
   *  ready — as does an engine that drives its own protocol off-thread with
   *  no glue script at all (DOSBox), which never rides `boot()`.
   *  Returns a disposer that removes the guard's window-frame listeners
   *  (`teardown()`'s canvas clone only drops canvas-side ones), so a driver
   *  that reboots must dispose the old guard before dropping the old
   *  canvas. */
  installRefocusGuard(): Dispose;
  /** The managed `<canvas>` element — for a program's own cosmetic
   *  needs (DOOM adds its `.doom-canvas` class) that don't belong in
   *  `EngineHostOpts`. */
  canvasEl(): HTMLElement;
  blitTarget(): BlitTarget;
  /** Transfer this canvas's rendering control OFFSCREEN and hand back the
   *  `OffscreenCanvas` — for an engine whose OWN worker renders the whole
   *  surface itself (DOSBox: SDL1 runs off-thread and draws straight into a
   *  transferred canvas), as opposed to a glue-managed `boot()` engine that
   *  the main thread hands its canvas ELEMENT to instead. `OffscreenCanvas`
   *  is a webworker-lib type (like `BlitTarget`'s `ImageData`), so a
   *  DOM-free caller may hold it and pass it straight into
   *  `Worker.postMessage(msg, [offscreen])` as a transferable without ever
   *  naming `HTMLCanvasElement`. Callable at most once per host — the
   *  underlying DOM call itself throws on a second transfer, same as
   *  calling it twice on a raw canvas would. */
  takeOffscreen(): OffscreenCanvas;
  /** Grab focus into the canvas (`preventScroll` baked in) — the "pull
   *  focus once the picker hands off to the booted engine" call. */
  focus(): void;
  setCssSize(w: number, h: number): void;
  requestFullscreen(): Promise<void>;
  /** Route a title string to the owning yore-window's titlebar — the
   *  non-glue-managed counterpart to `boot()`'s `windowTitle` option, for an
   *  engine whose glue runs off-thread and ships its own title strings back
   *  via postMessage instead of a JS-import patch on the main thread
   *  (ScummVM). */
  setWindowTitle(title: string): void;
  /** Dispatch a window `resize` event — the signal an emscripten glue's own
   *  resize handler listens for to re-read the canvas's (already-updated)
   *  size/backing-store. For a "once-then-css"/"attr-driven" caller that
   *  manages its own backing-store math on every window-geom change (a
   *  non-SDL engine that reads `canvas.width`/`height` directly rather than
   *  probing CSS itself — see the sdl-emscripten rules doc's sizing-mode
   *  section) and must re-notify the engine after each resize, mirroring the
   *  one synthetic dispatch `boot()` already fires post-boot under
   *  "once-then-css". */
  notifyResize(): void;
  /** The full teardown choreography from the rules doc: engine-specific
   *  pre-step → pauseMainLoop → audio-context close → canvas clone/replace
   *  (drops SDL's canvas-side listeners) → JSEvents drop (drops SDL's
   *  window/document-side listeners) → getElementById-shim restore →
   *  (classic mode only) ABORT/calledRun reset + script-tag removal +
   *  `window.Module` delete. */
  teardown(opts?: EngineTeardownOpts): Promise<void>;
}

// ── shared glue-global helpers (also usable by a program's `preRun`) ────

/** Read a debug-override global a test harness sets ahead of time (DOOM:
 *  `window.DOOM_CFG_OVERRIDE`) — a narrow, typed read of one named window
 *  property, so a DOM-free `preRun` closure never names `window` itself. */
export function readWindowString(name: string): string | undefined {
  const v = (window as unknown as Record<string, unknown>)[name];
  return typeof v === "string" ? v : undefined;
}

/** Write a key onto the glue's `window.ENV` object — classic-script builds
 *  attach a top-level `var ENV` (see the rules doc's "classic-script
 *  globals" section). DOOM sets `ENV.TEXTSCREEN_FONT` before the runtime
 *  reads it during `preRun`. No-ops if the glue hasn't attached `ENV` yet. */
export function setGlueEnv(key: string, value: string): void {
  const env = (window as unknown as { ENV?: Record<string, string> }).ENV;
  if (env) env[key] = value;
}

// ── internal DOM helpers (ports of js/wasm-canvas.ts's fixes) ───────────

function registerSpecialHTMLTargets(id: string, el: HTMLElement): void {
  const sht = (window as unknown as { specialHTMLTargets?: Record<string, HTMLElement> })
    .specialHTMLTargets;
  if (!sht) return;
  sht["#canvas"] = el;
  sht["#" + id] = el;
  sht[id] = el;
  sht["canvas"] = el;
}

/** Shim `document.getElementById` for a whole map of ids at once — the
 *  canvas plus any `EngineHostOpts.extraIds` (TuxRacer.js's HUD elements). */
function installGetElementByIdShim(ids: ReadonlyMap<string, HTMLElement>): Dispose {
  const orig = document.getElementById.bind(document);
  document.getElementById = (lookupId: string) => ids.get(lookupId) ?? orig(lookupId);
  return () => {
    document.getElementById = orig;
  };
}

function adaptShadowCanvasRect(canvas: HTMLCanvasElement): void {
  const origRect = canvas.getBoundingClientRect.bind(canvas);
  canvas.getBoundingClientRect = () => {
    const r = origRect();
    return new DOMRect(r.x, r.y, canvas.offsetWidth, canvas.offsetHeight);
  };
}

// A mouse-look engine (ClassiCube) re-requests pointer lock on every canvas
// click. Chrome rejects `requestPointerLock()` for ~1s after the user exits a
// lock (Esc), and an emscripten glue's own EM_ASM call site doesn't catch the
// returned promise — so the SecurityError surfaces as an unhandled rejection,
// which the desktop turns into a BSOD over a perfectly healthy engine. This
// guard swallows both a synchronous throw and a promise rejection (the next
// click re-acquires the lock normally); installed unconditionally, same
// posture as `registerSpecialHTMLTargets` — a harmless no-op for a build that
// never calls `requestPointerLock` at all.
function installPointerLockGuard(canvas: HTMLCanvasElement): void {
  const orig = canvas.requestPointerLock?.bind(canvas);
  if (!orig) return;
  const guarded = (...args: Parameters<typeof orig>): Promise<void> | undefined => {
    let r: ReturnType<typeof orig> | undefined;
    try {
      r = orig(...args);
    } catch {
      return undefined;
    }
    if (r && typeof r.then === "function") r.catch(() => {});
    return r;
  };
  canvas.requestPointerLock = guarded as typeof orig;
}

function dispatchWindowResize(): void {
  window.dispatchEvent(new UIEvent("resize"));
}

/** Walk up through one shadow boundary (an app body's shadow root → its
 *  host) to the owning `.yore-window` frame — the same lookup every one of
 *  this file's window-facing helpers needs (refocus guard, title routing,
 *  the "external" sizing wiring). Returns `null` if the canvas isn't (yet)
 *  inside a mounted window. */
function resolveOwningWindow(canvas: HTMLCanvasElement): Element | null {
  const root = canvas.getRootNode() as ShadowRoot | Document;
  const rootHost = "host" in root ? root.host : null;
  return ((rootHost as Element | null) || canvas).closest(TK_WINDOW_SEL);
}

function wireRefocusGuard(canvas: HTMLCanvasElement): Dispose {
  const canvasRoot = canvas.getRootNode() as ShadowRoot | Document;
  const win = resolveOwningWindow(canvas);
  if (!win) return () => {};
  const refocus = () => {
    if (canvas.isConnected && canvasRoot.activeElement !== canvas) {
      canvas.focus({ preventScroll: true });
    }
  };
  win.addEventListener("pointerdown", refocus, true);
  win.addEventListener("mousedown", refocus, true);
  win.addEventListener("focusin", refocus, true);
  // These are window-frame listeners, NOT canvas-side ones — teardown()'s
  // canvas clone/replace does not drop them, so the disposer is the only way
  // back off the window (engine.ts's classic pointerdown cleanup pairing).
  return () => {
    win.removeEventListener("pointerdown", refocus, true);
    win.removeEventListener("mousedown", refocus, true);
    win.removeEventListener("focusin", refocus, true);
  };
}

function applyWindowTitleRouting(canvas: HTMLCanvasElement, format: (t: string) => string): void {
  const g = window as unknown as {
    wasmImports?: Record<string, unknown>;
    UTF8ToString?: (ptr: number) => string;
  };
  const imports = g.wasmImports;
  const utf8ToString = g.UTF8ToString;
  if (!imports || typeof utf8ToString !== "function") {
    console.warn("[engine-host] routeWindowTitle: glue not loaded — title not routed");
    return;
  }
  const win = resolveOwningWindow(canvas) as TitledWindowEl | null;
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
    console.warn("[engine-host] routeWindowTitle: set_window_title import not found");
  }
}

function dropJSEventListeners(): void {
  try {
    (
      window as unknown as { JSEvents?: { removeAllEventListeners?(): void } }
    ).JSEvents?.removeAllEventListeners?.();
  } catch (e) {
    console.warn("[engine-host] removeAllEventListeners failed:", e);
  }
}

function audioContextOf(instance: unknown): AudioContext | null {
  const rec = instance as
    | { SDL2?: { audioContext?: AudioContext }; audioContext?: AudioContext }
    | null
    | undefined;
  return rec?.SDL2?.audioContext || rec?.audioContext || null;
}

function installTeardownErrorSuppression(matchStack: string, ms: number): void {
  const fromMatch = (stack: string | undefined, filename: string | undefined) =>
    (typeof stack === "string" && stack.includes(matchStack)) ||
    (typeof filename === "string" && filename.includes(matchStack));
  const onError = (e: ErrorEvent) => {
    if (fromMatch(e.error?.stack, e.filename)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  };
  const onReject = (e: PromiseRejectionEvent) => {
    const reason = e.reason as { stack?: string } | undefined;
    if (fromMatch(reason?.stack, undefined)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  };
  window.addEventListener("error", onError, true);
  window.addEventListener("unhandledrejection", onReject, true);
  setTimeout(() => {
    window.removeEventListener("error", onError, true);
    window.removeEventListener("unhandledrejection", onReject, true);
  }, ms);
}

// MODULARIZE factory scripts are loaded once per session and reused across
// launches (each call makes a fresh, scope-isolated instance) — module-level
// so the cache survives across multiple `createEngineHost()` calls (repeated
// app quit/relaunch within one tab session), mirroring DOOM's old
// module-level `factoryScriptPromise`.
const modularizeFactoryCache = new Map<string, Promise<void>>();

function loadModularizeFactory(scriptUrl: string, factoryName: string): Promise<void> {
  const w = window as unknown as Record<string, unknown>;
  if (typeof w[factoryName] === "function") return Promise.resolve();
  let p = modularizeFactoryCache.get(scriptUrl);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = scriptUrl;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        modularizeFactoryCache.delete(scriptUrl);
        reject(new Error("engine-host: script load failed (" + scriptUrl + ")"));
      };
      document.head.appendChild(s);
    });
    modularizeFactoryCache.set(scriptUrl, p);
  }
  return p;
}

/** Load a classic (non-module) `<script>` into `document.head`. Exported so a
 *  program-level driver whose content isn't booted through a full
 *  `EngineHost` instance at all (WASM-4's `<wasm4-app>` — a page-lifetime Lit
 *  runtime, not an SDL/emscripten canvas engine) can still reuse the one
 *  document.head-script-loading primitive instead of reaching for
 *  `document.head.appendChild` itself. Not deduplicated by URL — a caller
 *  that must only ever load a given script once (WASM-4: loading its glue
 *  twice re-registers the custom element and throws) caches the returned
 *  promise itself, the same way `EngineHost.boot()`'s own callers do. */
export function loadClassicScript(url: string): Promise<HTMLScriptElement> {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.async = true;
    s.onload = () => resolve(s);
    s.onerror = () => reject(new Error("engine-host: script load failed (" + url + ")"));
    document.head.appendChild(s);
  });
}

// ── the worker-blit canvas (Machines' v86/qemu backends) ────────────────
//
// Distinct from the GUI `Canvas` Widget: that Widget calls
// `transferControlToOffscreen()`, which PINS the element's intrinsic
// `width`/`height` content ATTRIBUTES at transfer time — later resizes go
// through the offscreen context only and never touch the element's own
// attributes again. Machines' v86/qemu backends need the OPPOSITE: the
// guest's native resolution changes at runtime (text→graphical mode, a
// Settings change), and `screen-host.ts`'s `fitWindowToGuest` re-fits the
// yore-window by watching the visible canvas's `width`/`height` ATTRIBUTES
// with a `MutationObserver` — so the backing store must stay a plain,
// never-transferred 2D canvas whose size is driven through ordinary
// attribute writes (`setSize`), exactly like a classic un-transferred
// canvas always has.

/** The narrow 2D-draw surface `BlitCanvas.ctx()` hands out — the two
 *  primitives Machines' worker-blit backends draw with (a decoded
 *  `ImageBitmap` frame, or a raw pixel buffer for a SAB-backed engine).
 *  Never the raw `CanvasRenderingContext2D` type. */
export interface BlitCanvas2D {
  putImageData(data: ImageData, x: number, y: number): void;
  drawImageBitmap(bmp: ImageBitmap, x: number, y: number): void;
}

export interface BlitCanvas {
  /** The canvas node handle — append/style/attr it like any other `HTMLElement`. */
  readonly el: HTMLElement;
  /** Set the canvas's `width`/`height` content ATTRIBUTES (never transferred
   *  offscreen, so this is a live resize an external `MutationObserver`
   *  keeps seeing — see the module note above). */
  setSize(w: number, h: number): void;
  ctx(): BlitCanvas2D;
}

/** Create a fresh, detached, never-transferred on-screen 2D canvas for a
 *  worker-driven "blit frames the host receives over postMessage" guest
 *  screen. Append `.el` wherever it belongs (`mountGuestScreen`, typically)
 *  and size it with `setSize`, never by writing `.el`'s attrs directly. */
export function createBlitCanvas(): BlitCanvas {
  const el = document.createElement("canvas");
  const raw = el;
  if (!(raw instanceof HTMLCanvasElement)) {
    throw new Error("engine-host: created element is not a <canvas>");
  }
  const ctx2d = raw.getContext("2d");
  if (!ctx2d) throw new Error("engine-host: 2d context unavailable");
  return {
    el,
    setSize(w: number, h: number): void {
      el.setAttribute("width", String(w));
      el.setAttribute("height", String(h));
    },
    ctx(): BlitCanvas2D {
      return {
        putImageData: (data, x, y) => ctx2d.putImageData(data, x, y),
        drawImageBitmap: (bmp, x, y) => ctx2d.drawImage(bmp, x, y),
      };
    },
  };
}

/** Inject a `<style id="…">` into `document.head` containing `css`, once per
 *  id (idempotent — a page-lifetime resource). For CSS a program needs
 *  available document-WIDE rather than scoped to any one app's shadow root —
 *  WASM-4's `<wasm4-app>` mounts its OWN nested shadow root the program
 *  doesn't own, so a per-app `native stylesheet adoption`/`adoptWhenRooted` can't reach into
 *  it; an injected `@font-face` is a document-wide resource anyway (fonts
 *  aren't shadow-scoped), so a real document-level `<style>` is correct here,
 *  not a workaround. */
export function adoptDocumentCss(id: string, css: string): void {
  if (document.getElementById(id)) return;
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}

/** Serve `bytes` for the next `fetch(url)` whose url ends with `urlSuffix`,
 *  by monkey-patching `globalThis.fetch` — the boot-fetch interception a
 *  glue-managed custom element that fetches its own cart/rom itself on
 *  construction/connect needs (WASM-4's `<wasm4-app>` requests "cart.wasm";
 *  nothing else in a `.hostEl()` driver can hand it bytes directly, and an
 *  unhandled 404 there would otherwise reach the desktop's BSOD handler).
 *  Every other URL falls through to the real `fetch`. Returns a disposer
 *  that restores the original `fetch`; the caller is responsible for calling
 *  it once the boot fetch has had time to land (WASM-4 waits out a fixed
 *  settle window after mounting the element — there's no boot-complete
 *  signal to await instead). */
export function serveBootFetch(urlSuffix: string, bytes: Uint8Array, contentType: string): Dispose {
  const origFetch = globalThis.fetch;
  globalThis.fetch = ((url: RequestInfo | URL, ...args: [RequestInit?]) => {
    if (typeof url === "string" && url.endsWith(urlSuffix)) {
      return Promise.resolve(
        new Response(bytes as BodyInit, { status: 200, headers: { "content-type": contentType } }),
      );
    }
    return origFetch.call(globalThis, url, ...args);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = origFetch;
  };
}

// ── the host ──────────────────────────────────────────────────────────

export function createEngineHost(opts: EngineHostOpts): EngineHost {
  const canvasElHandle = document.createElement("canvas");
  opts.attach.append(canvasElHandle);
  return createEngineHostForCanvas(opts, canvasElHandle, true);
}

/**
 * Bind the engine-host capability to a canvas already created by a retained
 * renderer capability. This stays inside sdk/platform: app code receives only
 * the value-shaped EngineSurface registration, never the native canvas.
 */
export function createEngineHostOnCanvas(
  canvas: HTMLCanvasElement,
  opts: Omit<EngineHostOpts, "attach">,
): EngineHost {
  const attach = canvas.parentElement;
  if (!attach) throw new Error("engine-host: retained canvas has no host");
  return createEngineHostForCanvas({ ...opts, attach }, canvas, false);
}

function createEngineHostForCanvas(
  opts: EngineHostOpts,
  canvasElHandle: HTMLCanvasElement,
  replaceCanvasOnTeardown: boolean,
): EngineHost {
  canvasElHandle.setAttribute("id", opts.canvasId);
  if (opts.tabIndex != null) canvasElHandle.setAttribute("tabindex", String(opts.tabIndex));
  if (opts.size) {
    canvasElHandle.setAttribute("width", String(opts.size.width));
    canvasElHandle.setAttribute("height", String(opts.size.height));
  }
  if (opts.contextMenu === "suppress") {
    (() => {
      const controller = new AbortController();
      canvasElHandle.addEventListener("contextmenu", (e) => e.preventDefault(), {
        signal: controller.signal,
      });
      return () => controller.abort();
    })();
  }
  const rawEl = canvasElHandle;
  if (!(rawEl instanceof HTMLCanvasElement)) {
    throw new Error("engine-host: created element is not a <canvas>");
  }
  const canvas = rawEl;

  let mode: "classic" | "modularize" | "self-managed" | null = null;
  let instance: unknown = null;
  let scriptEl: HTMLScriptElement | null = null;
  let restoreGetElementById: Dispose | null = null;
  let disposeRefocusGuard: Dispose | null = null;
  let ctx2d: CanvasRenderingContext2D | null = null;
  let dispatchedOnce = false;

  // "external"/"once-then-css" resize wiring — not exercised by DOOM's
  // "attr-driven" boot (a fixed-size window whose patched glue no-ops SDL's
  // resize callback entirely — see the rules doc's "Browser-window
  // coupling" section). ScummVM (`fitToCanvas`) is the first real
  // "external" consumer; see the rules doc's fuller recipe.
  if (opts.sizing === "external") {
    // The stage is typically still DETACHED when createEngineHost() runs (the
    // caller builds chrome before mounting it into the .hostEl() host), so
    // resolveOwningWindow(canvas) would resolve against the canvas's
    // not-yet-attached root and always return null. Resolve LAZILY instead —
    // on every ResizeObserver tick — and register the "geom-changed" listener
    // only once the canvas is actually rooted under a `.yore-window` (a retry
    // ResizeObserver, same shape as `adoptElementWhenRooted` in dom.ts).
    const ownerWin = (): HTMLElement | null => {
      const w = resolveOwningWindow(canvas);
      return w instanceof HTMLElement ? w : null;
    };

    const onGeomChanged = () => {
      const winEl = ownerWin();
      const fit = opts.fitToCanvas;
      if (fit?.readyGate && !fit.readyGate()) return;
      let w: number, h: number;
      if (fit && winEl) {
        w = winEl.offsetWidth - fit.windowBorder.width;
        h = winEl.offsetHeight - fit.windowBorder.height;
        if (w < fit.minWidth || h < fit.minHeight) return;
        opts.attach.style.setProperty("width", w + "px");
        opts.attach.style.setProperty("height", h + "px");
      } else {
        const box = opts.attach.getBoundingClientRect();
        w = box.width;
        h = box.height;
      }
      canvasElHandle.style.setProperty("width", w + "px");
      canvasElHandle.style.setProperty("height", h + "px");
      window.dispatchEvent(new UIEvent("resize"));
    };
    const attachRetry = new ResizeObserver(() => {
      if (!canvas.isConnected) return;
      const winEl = ownerWin();
      if (!winEl) return;
      windowHandle(winEl).onGeomSettled(onGeomChanged);
      attachRetry.disconnect();
    });
    attachRetry.observe(canvas);

    new ResizeObserver(() => {
      if (document.fullscreenElement) return;
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      opts.onGeom?.(cw, ch);
      const fit = opts.fitToCanvas;
      if (fit && cw >= fit.minWidth && ch >= fit.minHeight) {
        opts.attach.style.setProperty("width", cw + "px");
        opts.attach.style.setProperty("height", ch + "px");
        if (fit.resizeWindow) {
          const winEl = ownerWin();
          if (winEl) {
            winEl.style.width = cw + fit.windowBorder.width + "px";
            winEl.style.height = ch + fit.windowBorder.height + "px";
          }
        }
      }
    }).observe(canvas);
  }

  function ensureCanvasWiring(): void {
    registerSpecialHTMLTargets(opts.canvasId, canvas);
    const ids = new Map<string, HTMLElement>([[opts.canvasId, canvas]]);
    if (opts.extraIds) {
      for (const [id, el] of Object.entries(opts.extraIds)) ids.set(id, el);
    }
    // A failed boot() leaves the shim installed (the driver may retry on the
    // next show); restore any prior install first so retries never stack
    // shims — teardown() then restores to the true document original.
    restoreGetElementById?.();
    restoreGetElementById = installGetElementByIdShim(ids);
    adaptShadowCanvasRect(canvas);
    installPointerLockGuard(canvas);
  }

  return {
    async boot(bootOpts: EngineBootOpts): Promise<EngineBridge> {
      ensureCanvasWiring();

      if (bootOpts.mode === "self-managed") {
        // No glue to load, no Module to inject `canvas` into — the program
        // resolves its own engine module and reads the canvas back out via
        // the getElementById shim `ensureCanvasWiring()` just installed.
        mode = "self-managed";
      } else {
        const moduleConfig = bootOpts.moduleConfig;
        if (!moduleConfig) {
          throw new Error("engine-host: " + bootOpts.mode + " boot needs moduleConfig");
        }
        moduleConfig.canvas = canvas;

        if (bootOpts.mode === "modularize") {
          if (!bootOpts.scriptUrl || !bootOpts.factoryName) {
            throw new Error("engine-host: modularize boot needs scriptUrl + factoryName");
          }
          await loadModularizeFactory(bootOpts.scriptUrl, bootOpts.factoryName);
          const w = window as unknown as Record<string, unknown>;
          const factory = w[bootOpts.factoryName] as
            | ((cfg: Record<string, unknown>) => Promise<unknown>)
            | undefined;
          if (!factory) {
            throw new Error("engine-host: " + bootOpts.factoryName + " missing after script load");
          }
          instance = await factory(moduleConfig);
        } else {
          if (!bootOpts.scriptUrl) throw new Error("engine-host: classic boot needs scriptUrl");
          scriptEl = await loadClassicScript(bootOpts.scriptUrl);
          instance = (window as unknown as Record<string, unknown>).Module;
        }
        mode = bootOpts.mode;
      }

      if (bootOpts.windowTitle) {
        applyWindowTitleRouting(canvas, bootOpts.windowTitle.format ?? ((t) => t));
      }

      if (opts.sizing === "once-then-css" && !dispatchedOnce) {
        dispatchedOnce = true;
        dispatchWindowResize();
      }

      // Canvas needs focus for SDL2's emscripten key handling to fire.
      // Initial focus + a focus-grabbing handler on ANY pointer activity
      // inside the window (chrome clicks otherwise steal focus off canvas).
      canvas.focus({ preventScroll: true });
      disposeRefocusGuard = wireRefocusGuard(canvas);

      return { instance };
    },

    transferToWorker(): OffscreenCanvas {
      ensureCanvasWiring();
      return canvas.transferControlToOffscreen();
    },

    canvasEl(): HTMLElement {
      return canvasElHandle;
    },

    takeOffscreen(): OffscreenCanvas {
      return canvas.transferControlToOffscreen();
    },

    blitTarget(): BlitTarget {
      if (!ctx2d) {
        ctx2d = canvas.getContext("2d");
        if (!ctx2d) throw new Error("engine-host: 2d context unavailable");
      }
      const ctx = ctx2d;
      return {
        putImageData: (data, x, y) => ctx.putImageData(data, x, y),
        width: () => canvas.width,
        height: () => canvas.height,
      };
    },

    focus(): void {
      canvas.focus({ preventScroll: true });
    },

    installRefocusGuard(): Dispose {
      return wireRefocusGuard(canvas);
    },

    setCssSize(w: number, h: number): void {
      canvasElHandle.style.setProperty("width", w + "px");
      canvasElHandle.style.setProperty("height", h + "px");
    },

    notifyResize(): void {
      dispatchWindowResize();
    },

    async requestFullscreen(): Promise<void> {
      await canvas.requestFullscreen?.();
    },

    setWindowTitle(title: string): void {
      const win = resolveOwningWindow(canvas) as TitledWindowEl | null;
      win?.setTitle(title);
    },

    async teardown(teardownOpts: EngineTeardownOpts = {}): Promise<void> {
      // The refocus guard lives on the WINDOW frame, not the canvas — neither
      // clone/replace nor retained-host removal can drop it, so dispose it
      // explicitly first.
      disposeRefocusGuard?.();
      disposeRefocusGuard = null;
      if (teardownOpts.suppressErrorsMatching) {
        installTeardownErrorSuppression(
          teardownOpts.suppressErrorsMatching,
          teardownOpts.suppressErrorsMs ?? 2500,
        );
      }
      try {
        teardownOpts.beforeTeardown?.();
      } catch (e) {
        console.warn("[engine-host] beforeTeardown:", e);
      }
      try {
        (instance as { pauseMainLoop?: () => void } | null)?.pauseMainLoop?.();
      } catch (e) {
        console.warn("[engine-host] pauseMainLoop:", e);
      }
      const ac = audioContextOf(instance);
      if (ac) {
        try {
          ac.close();
        } catch {
          /* already closed */
        }
      }
      // SDL2's input listeners are attached to canvas + window. A host-owned
      // canvas is replaced with a clone to drop canvas-side listeners; a
      // renderer-owned canvas is removed with its retained capability instead.
      // Window-side listeners are dropped by dropJSEventListeners below (they
      // DON'T leak harmlessly — see the rules doc's "classic-script globals"
      // section).
      if (replaceCanvasOnTeardown && canvas.parentNode) {
        const clone = canvas.cloneNode(false) as HTMLCanvasElement;
        canvas.parentNode.replaceChild(clone, canvas);
      }
      dropJSEventListeners();
      restoreGetElementById?.();
      restoreGetElementById = null;

      if (mode === "classic") {
        const w = window as unknown as { Module?: unknown; ABORT?: boolean; calledRun?: boolean };
        if (w.Module === instance) {
          w.ABORT = true;
          w.calledRun = false;
          delete w.Module;
        }
        scriptEl?.remove();
        scriptEl = null;
      }
      // MODULARIZE builds: each instance is scope-isolated inside its
      // factory closure, so there's no shared `window.Module`/ABORT/
      // calledRun to reset — the factory script itself stays loaded and is
      // reused by the next launch (see `modularizeFactoryCache` above).
      instance = null;
    },
  };
}
