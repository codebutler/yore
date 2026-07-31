// ClassiCube engine host — loads vendor/classicube/ClassiCube.js (a MODULARIZE'd
// Emscripten factory), creates the WebGL <canvas> inside the toolkit view's
// stage host element, and binds the wasm to it. This is the genuinely
// DOM-owning residue of the app (a `.ts` driver dynamically imported by
// index.ts, so it stays outside the sdk/gui no-DOM gate — same split as
// Machines' typed views vs its DOM drivers).
//
// ClassiCube's web build is single-threaded and WebGL-rendered. It runs on the
// MAIN THREAD: its interop is deeply DOM-coupled — 2D-canvas font rendering,
// clipboard, on-screen keyboard, fullscreen — so a Worker/OffscreenCanvas port
// (the TIC-80/ScummVM model) is not viable, and off-thread WebGL hits
// emscripten's EGL-proxies-to-main wall (software rendering would make a 3D
// voxel engine unplayable). The game loop is emscripten's rAF MainLoop, so it
// yields every frame like the other games (not a synchronous block).
// Single-threaded ⇒ no SharedArrayBuffer ⇒ COOP/COEP-safe.
//
// MODULARIZE (required for relaunch, per .claude/rules/sdl-emscripten.md): a
// classic-script glue re-injected on the second launch throws "Identifier
// 'ExitStatus' already declared" (top-level lexical bindings can't redeclare).
// The factory gives each launch an isolated closure, so open→quit→open works
// and torn-down instances can't trample the shared emscripten globals.
//
// Shadow DOM: ClassiCube resolves its canvas via emscripten's "#canvas"
// selector (set_canvas_element_size / pointerlock / get_element_css_size) — a
// document.querySelector that can't pierce the shadow root. The vendored glue is
// codemod-patched (patch-glue.mjs) so findEventTarget resolves the canvas
// selectors straight to Module.canvas; adaptShadowCanvas here supplies the
// transform-free getBoundingClientRect the sizing/mouse math needs.
//
// Textures: the launcher normally fetches classicube.net/static/default.zip
// (unreachable + COEP-blocked). We hand it the vendored default.zip as a
// same-origin blob URL (Module.ccTexturePackUrl), so it loads offline; the
// interop patch also short-circuits when the pack is already in CCFS. Worlds +
// settings persist to IndexedDB via CCFS, inside the engine.
//
// DOM-typed driver (js/apps/classicube/engine.ts): checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it
// from the no-DOM gate), zero `any` — see .claude/rules/gui-apps.md's
// ".hostEl() host + driver" seam. Unlike doom/scummvm/tic80/dosbox, there is
// no separate `<name>-window.ts` here: index.ts (DOM-free, nodom-gated)
// imports this module dynamically and deliberately treats its exports as
// opaque at that boundary (see index.ts's own comment) — this file itself
// still gets the same DOM-typed, zero-`any` treatment as every other driver.

import { adaptShadowCanvas, installCanvasRefocus } from "../../wasm-canvas.ts";
import { releaseSlot } from "../../emscripten-slot.ts";
import { WINDOW_SEL } from "../../window-manager/window-el.ts";
import type { EmscriptenModuleConfig, EmscriptenModuleInstance } from "../../emscripten-types.ts";

// Absolute (base-path-safe) URL of the vendored engine — engine.ts is 3 dirs
// deep under js/apps/classicube/.
const VENDOR = new URL("../../../vendor/classicube/", import.meta.url).href;

// ClassiCube's boot config carries one extra field beyond the shared shape:
// the vendored texture-pack blob URL (see the file header's "Textures" note).
interface ClassiCubeModuleConfig extends EmscriptenModuleConfig {
  ccTexturePackUrl: string;
}

interface ClassiCubeWindowGlobals {
  createClassiCube?(config: ClassiCubeModuleConfig): Promise<EmscriptenModuleInstance>;
}

// Opaque engine instance handle — DOM types stay internal.
interface EngineInstance {
  canvas: HTMLCanvasElement;
  module: EmscriptenModuleInstance;
  texturePackUrl: string;
  cleanups: (() => void)[];
}

let instance: EngineInstance | null = null; // { canvas, module, texturePackUrl, cleanups } once booted
let bootPromise: Promise<unknown> | null = null; // in-flight boot, dedup'd across callers
let factoryPromise: Promise<NonNullable<ClassiCubeWindowGlobals["createClassiCube"]>> | null = null; // one-time load of the createClassiCube factory

export function getInstance(): unknown {
  return instance;
}

// Load the MODULARIZE factory <script> once per session (it defines the global
// createClassiCube). Each launch then calls the factory for a fresh instance.
function loadFactory(): Promise<NonNullable<ClassiCubeWindowGlobals["createClassiCube"]>> {
  const w = window as unknown as ClassiCubeWindowGlobals;
  if (w.createClassiCube) return Promise.resolve(w.createClassiCube);
  if (factoryPromise) return factoryPromise;
  factoryPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = VENDOR + "ClassiCube.js";
    s.async = true;
    s.onload = () =>
      w.createClassiCube
        ? resolve(w.createClassiCube)
        : reject(new Error("classicube: createClassiCube missing after load"));
    s.onerror = () => {
      factoryPromise = null;
      reject(new Error("classicube: glue script failed to load"));
    };
    document.head.appendChild(s);
  });
  return factoryPromise;
}

export interface BootEngineOptions {
  host: unknown; // opaque handle to stage element; cast internally
  onStatus?: ((text: string) => void) | null;
}

/**
 * Boot ClassiCube into `host` (the toolkit view's stage element). Creates the
 * <canvas> inside it. Dedup'd: concurrent callers share one boot.
 */
export async function bootEngine({ host, onStatus = null }: BootEngineOptions): Promise<unknown> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!host) throw new Error("bootEngine: host is required");
  // Cast the opaque host to HTMLElement once at entry.
  const bootHost = host as HTMLElement;

  bootPromise = (async () => {
    const createClassiCube = await loadFactory();

    // The toolkit view hands us the raw stage element (Widget.hostEl); create
    // the WebGL <canvas> ClassiCube renders into and mount it there. No app CSS
    // (toolkit apps are zero-CSS), so the canvas carries its own inline style.
    const stage = bootHost;
    const canvas = document.createElement("canvas");
    canvas.id = "classicube-canvas";
    canvas.tabIndex = 0;
    canvas.style.cssText = "display:block;width:100%;height:100%;background:#000;outline:0;";
    stage.appendChild(canvas);

    // Vendored default texture pack → same-origin blob URL the launcher XHRs
    // (fully offline; no classicube.net fetch).
    const packBlob = await (await fetch(VENDOR + "default.zip")).blob();
    const texturePackUrl = URL.createObjectURL(packBlob);

    // ClassiCube reads canvas.width/height as its render resolution; size the
    // backing store to the stage up front (dpr-scaled, capped at 2×).
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    const syncSize = () => {
      const w = Math.max(320, stage?.clientWidth || 800);
      const h = Math.max(240, stage?.clientHeight || 480);
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
    };
    syncSize();
    // Transform-free getBoundingClientRect so ClassiCube's sizing/mouse math
    // isn't skewed by the yore-window's .fade-in scale (the #canvas selector
    // itself is handled by the glue codemod → Module.canvas).
    adaptShadowCanvas(canvas);

    // ClassiCube re-requests pointer lock for mouse-look. Chrome rejects
    // requestPointerLock() for ~1s after the user exits a lock (Esc), and
    // emscripten doesn't catch the returned promise — so the SecurityError
    // surfaces as an unhandled rejection, which the desktop turns into a BSOD.
    // Swallow the rejection (the next click re-acquires the lock normally).
    const origRPL = canvas.requestPointerLock?.bind(canvas);
    if (origRPL) {
      // The runtime can synchronously throw (or the promise can reject) before
      // requestPointerLock's DOM-lib return type (always `Promise<void>`)
      // reflects that reality — this shim swallows both, so the cast below is
      // narrowing back to the lib type, not widening to `any`.
      const guarded = (...args: Parameters<typeof origRPL>): Promise<void> | undefined => {
        let r: ReturnType<typeof origRPL> | undefined;
        try {
          r = origRPL(...args);
        } catch {
          return undefined;
        }
        if (r && typeof r.then === "function") r.catch(() => {});
        return r;
      };
      canvas.requestPointerLock = guarded as typeof origRPL;
    }

    const cleanups: (() => void)[] = [];
    let readyResolve!: () => void;
    let bootReject!: (err: Error) => void;
    const ready = new Promise<void>((res, rej) => {
      readyResolve = res;
      bootReject = rej;
      setTimeout(() => rej(new Error("classicube: never finished loading")), 60_000);
    });

    const mod = await createClassiCube({
      canvas,
      ccTexturePackUrl: texturePackUrl,
      locateFile: (path: string) => VENDOR + path,
      print: (t: string) => console.log("[classicube]", t),
      printErr: (t: string) => console.warn("[classicube]", t),
      // The launcher pipes load progress through setStatus; '' means "started".
      setStatus: (t: string) => {
        onStatus?.(t || "");
        if (t === "") readyResolve();
      },
      onAbort: (what: unknown) => bootReject(new Error("classicube aborted: " + what)),
    });

    // Resize: ClassiCube listens for a window 'resize' and re-reads the canvas
    // backing size. On a yore-window geom change (end of drag / maximize), resize
    // the backing store and nudge the engine. A ResizeObserver on the stage
    // covers programmatic layout changes.
    const onGeom = () => {
      syncSize();
      window.dispatchEvent(new UIEvent("resize"));
    };
    const canvasRoot = canvas.getRootNode() as ShadowRoot | Document;
    const rootHost = "host" in canvasRoot ? canvasRoot.host : null;
    const win = (rootHost as Element | null)?.closest?.(WINDOW_SEL);
    if (win) {
      win.addEventListener("yore-window-geom-changed", onGeom);
      cleanups.push(() => win.removeEventListener("yore-window-geom-changed", onGeom));
    }
    const ro = new ResizeObserver(onGeom);
    if (stage) ro.observe(stage);
    cleanups.push(() => {
      try {
        ro.disconnect();
      } catch {
        /* ignore */
      }
    });

    await ready;

    // SDL reads keys off the focused canvas; pointer activity on the window
    // chrome steals focus, so re-grab it (gated off after teardown).
    installCanvasRefocus(canvas, { isLive: () => instance !== null });

    const handle: EngineInstance = { canvas, module: mod, texturePackUrl, cleanups };
    instance = handle;
    canvas.focus?.({ preventScroll: true });
    return handle;
  })().catch((err: unknown) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Tear the engine down so a later bootEngine() starts fresh. Each MODULARIZE
// instance is isolated, so there are no shared globals to reset — we just stop
// this instance: pause the rAF loop and remove the window/document/canvas SDL
// listeners it registered (they'd otherwise keep firing input into the dead
// instance and double up once a new one launches). The wasm heap is released
// once the last reference drops.
export function shutdownEngine(): void {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;

  for (const fn of inst.cleanups || []) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  const m = inst.module;
  try {
    m?.pauseMainLoop?.();
  } catch {
    /* ignore */
  }
  try {
    m?.JSEvents?.removeAllEventListeners?.();
  } catch {
    /* ignore */
  }
  try {
    // Drop any canvas-side listeners by replacing the element with a clone.
    const c = inst.canvas;
    if (c && c.parentNode) c.parentNode.replaceChild(c.cloneNode(false), c);
  } catch {
    /* ignore */
  }
  try {
    if (inst.texturePackUrl) URL.revokeObjectURL(inst.texturePackUrl);
  } catch {
    /* ignore */
  }
  releaseSlot("classicube");
}
