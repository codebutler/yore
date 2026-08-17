// ClassiCube engine host — loads vendor/classicube/ClassiCube.js (a MODULARIZE'd
// Emscripten factory), and boots it through sdk/platform/engine-host.ts.
// This module is DOM-FREE and strictly-typed (zero `any` / cast-to-DOM) —
// checked with the no-DOM lib by tsconfig.nodom.json. Everything genuinely
// DOM-owning (canvas creation, specialHTMLTargets/getElementById wiring, the
// boot-time focus grab + refocus guard, the pointer-lock re-request guard,
// and the full teardown choreography) lives in `sdk/platform/engine-host.ts`;
// this file drives it through its typed, DOM-free surface only, using
// `Host`/`HTMLElement` (sdk/platform/dom.ts) for the one opaque host handle and the
// resize wiring below — same posture as pinball-window.ts / doom-window.ts.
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
// selectors straight to Module.canvas; sdk/platform/engine-host.ts supplies the
// transform-free getBoundingClientRect the sizing/mouse math needs.
//
// Sizing: ClassiCube is NOT SDL2 — it doesn't probe the canvas's CSS box
// itself. It reads `canvas.width`/`height` (the backing-store ATTRS) as its
// render resolution, and only re-checks them when it observes a window
// `resize` event (see the sdl-emscripten rules doc's sizing-mode section: this
// is the "old prebuilt glue that can't external-size itself" shape, hence
// engine-host's "once-then-css" mode — no automatic resize wiring, we own the
// backing-store math and notify the engine ourselves via `notifyResize()`).
//
// Pointer lock: ClassiCube re-requests it on every canvas click for
// mouse-look; the Chrome ~1s post-Esc rejection is guarded generically inside
// engine-host.ts (installPointerLockGuard), not here.
//
// Textures: the launcher normally fetches classicube.net/static/default.zip
// (unreachable + COEP-blocked). We hand it the vendored default.zip as a
// same-origin blob URL (Module.ccTexturePackUrl), so it loads offline; the
// interop patch also short-circuits when the pack is already in CCFS. Worlds +
// settings persist to IndexedDB via CCFS, inside the engine.

import { createEngineHost, type EngineHost } from "../../../sdk/platform/engine-host.ts";
import {
  devicePixelRatio,
  type Dispose,
  type Host,
  elementWindow,
  observeElementSize,
} from "../../../sdk/platform/dom.ts";
import { releaseSlot } from "../../emscripten-slot.ts";

// Absolute (base-path-safe) URL of the vendored engine — engine.ts is 3 dirs
// deep under js/apps/classicube/.
const VENDOR = new URL("../../../vendor/classicube/", import.meta.url).href;

// ClassiCube's Module shape — the MODULARIZE'd emscripten glue exposes its
// own `JSEvents` table on the resolved instance (`Module["JSEvents"]=JSEvents`
// in the vendored glue), NOT on `window` (that's the classic-script-only
// convention `EngineHost.teardown()`'s generic `dropJSEventListeners()` covers
// — a harmless no-op here). Defined locally (not a DOM type) so this file
// stays DOM-free.
interface ClassicubeModuleInstance {
  JSEvents?: { removeAllEventListeners?(): void };
}

// Opaque handle to an active engine instance and its associated resources.
// Stored at module level for lifecycle management and deduplication.
interface EngineInstanceHandle {
  host: EngineHost;
  module: ClassicubeModuleInstance;
  texturePackUrl: string;
  cleanups: Dispose[];
}

let instance: EngineInstanceHandle | null = null; // active engine instance, if any
let bootPromise: Promise<unknown> | null = null; // in-flight boot, dedup'd across callers

export function getInstance(): unknown {
  return instance;
}

export interface BootEngineOptions {
  host: Host; // opaque handle to stage element; wrapped internally
  onStatus?: ((text: string) => void) | null;
}

/**
 * Boot ClassiCube into `host` (the toolkit view's stage element). Creates the
 * canvas inside it. Dedup'd: concurrent callers share one boot.
 */
export async function bootEngine({ host, onStatus = null }: BootEngineOptions): Promise<unknown> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!host) throw new Error("bootEngine: host is required");
  // Unwrap the opaque host ONCE at entry (the DOM-free driver posture — see
  // doom-window.ts / pinball-window.ts).
  const stageEl = host.node();

  bootPromise = (async () => {
    // Create the engine host, which abstracts away all DOM interactions.
    // "once-then-css" sizing: ClassiCube manages its own backing-store size
    // (see the module header's "Sizing" note) — engine-host installs no
    // automatic resize wiring in this mode, so we own it below.
    const engineHost = createEngineHost({
      canvasId: "canvas",
      sizing: "once-then-css",
      attach: stageEl,
      tabIndex: 0,
    });
    const canvasEl = engineHost.canvasEl();
    // No app CSS (toolkit apps are zero-CSS): fill the stage, dark bg, no
    // focus outline — was the canvas's inline `cssText` pre-port.
    canvasEl.style.setProperty("display", "block");
    canvasEl.style.setProperty("width", "100%");
    canvasEl.style.setProperty("height", "100%");
    canvasEl.style.setProperty("background", "#000");
    canvasEl.style.setProperty("outline", "0");

    // ClassiCube reads canvas.width/height as its render resolution; size the
    // backing store to the stage up front (dpr-scaled, capped at 2×) — before
    // the factory runs, so its first frame already sees the right resolution.
    let lastBw = -1;
    let lastBh = -1;
    const syncSize = (): void => {
      const dpr = Math.max(1, Math.min(devicePixelRatio(), 2));
      const w = Math.max(320, stageEl.clientWidth || 800);
      const h = Math.max(240, stageEl.clientHeight || 480);
      const bw = Math.round(w * dpr);
      const bh = Math.round(h * dpr);
      if (bw !== lastBw || bh !== lastBh) {
        lastBw = bw;
        lastBh = bh;
        canvasEl.setAttribute("width", String(bw));
        canvasEl.setAttribute("height", String(bh));
      }
    };
    syncSize();

    // Fetch the vendored texture pack blob URL (fully offline; no classicube.net fetch).
    const packBlob = await (await fetch(VENDOR + "default.zip")).blob();
    const texturePackUrl = URL.createObjectURL(packBlob);

    const cleanups: Dispose[] = [];
    let readyResolve!: () => void;
    let bootReject!: (err: Error) => void;
    const ready = new Promise<void>((res, rej) => {
      readyResolve = res;
      bootReject = rej;
      setTimeout(() => rej(new Error("classicube: never finished loading")), 60_000);
    });

    // Boot the engine through the platform abstraction.
    // ClassiCube uses the MODULARIZE factory pattern, so the script is loaded
    // and the factory is called by the EngineHost during boot.
    const bridge = await engineHost.boot({
      scriptUrl: VENDOR + "ClassiCube.js",
      mode: "modularize",
      factoryName: "createClassiCube",
      moduleConfig: {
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
      },
    });
    const mod = bridge.instance as ClassicubeModuleInstance;

    // Resize: ClassiCube listens for a window 'resize' and re-reads the canvas
    // backing size. On a yore-window geom change (end of drag / maximize), resize
    // the backing store and nudge the engine. A resize observer on the stage
    // covers programmatic layout changes.
    const win = elementWindow(stageEl);
    if (win) {
      cleanups.push(
        win.onGeomSettled(() => {
          syncSize();
          engineHost.notifyResize();
        }),
      );
    }
    const offObserve = observeElementSize(stageEl, () => {
      syncSize();
      engineHost.notifyResize();
    });
    cleanups.push(offObserve);

    await ready;

    // SDL reads keys off the focused canvas; pointer activity on the window
    // chrome steals focus, so re-grab it (engine-host's refocus guard covers
    // steady-state — this is the final boot-time grab, matching the classic
    // driver's `canvas.focus?.({ preventScroll: true })`).
    engineHost.focus();

    const handle: EngineInstanceHandle = {
      host: engineHost,
      module: mod,
      texturePackUrl,
      cleanups,
    };
    instance = handle;
    return handle;
  })().catch((err: unknown) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Tear the engine down so a later bootEngine() starts fresh. Each MODULARIZE
// instance is isolated, so there are no shared globals to reset — we just stop
// this instance: drop our own resize-wiring listeners, then let the
// EngineHost teardown handle the rest (pauseMainLoop, canvas clone/replace,
// JSEvents drop, getElementById-shim restore). The wasm heap is released once
// the last reference drops.
export async function shutdownEngine(): Promise<void> {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;

  for (const fn of inst.cleanups) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  try {
    await inst.host.teardown({
      // The MODULARIZE instance's own JSEvents table, not the classic-script
      // `window.JSEvents` EngineHost.teardown() otherwise drops — see the
      // `ClassicubeModuleInstance` comment above.
      beforeTeardown: () => {
        inst.module.JSEvents?.removeAllEventListeners?.();
      },
    });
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
