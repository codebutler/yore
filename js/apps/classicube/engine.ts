// ClassiCube engine host — loads vendor/classicube/ClassiCube.js (a MODULARIZE'd
// Emscripten factory), and boots it through sdk/platform/engine-host.ts.
// This module is DOM-FREE and strictly-typed (zero `any` / wrapEl / cast-to-DOM).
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
// Textures: the launcher normally fetches classicube.net/static/default.zip
// (unreachable + COEP-blocked). We hand it the vendored default.zip as a
// same-origin blob URL (Module.ccTexturePackUrl), so it loads offline; the
// interop patch also short-circuits when the pack is already in CCFS. Worlds +
// settings persist to IndexedDB via CCFS, inside the engine.

import { createEngineHost, type EngineHost } from "../../../sdk/platform/engine-host.ts";
import type { El } from "../../../sdk/platform/dom.ts";
import { releaseSlot } from "../../emscripten-slot.ts";

// Absolute (base-path-safe) URL of the vendored engine — engine.ts is 3 dirs
// deep under js/apps/classicube/.
const VENDOR = new URL("../../../vendor/classicube/", import.meta.url).href;

// Opaque handle to an active engine instance and its associated resources.
// Stored at module level for lifecycle management and deduplication.
interface EngineInstanceHandle {
  host: EngineHost;
  texturePackUrl: string;
}

let instance: EngineInstanceHandle | null = null; // active engine instance, if any
let bootPromise: Promise<unknown> | null = null; // in-flight boot, dedup'd across callers

export function getInstance(): unknown {
  return instance;
}

export interface BootEngineOptions {
  host: El; // opaque handle to stage element
  onStatus?: ((text: string) => void) | null;
}

/**
 * Boot ClassiCube into `host` (the toolkit view's stage element). Creates the
 * canvas inside it. Dedup'd: concurrent callers share one boot.
 */
export async function bootEngine({ host, onStatus = null }: BootEngineOptions): Promise<unknown> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    // Fetch the vendored texture pack blob URL (fully offline; no classicube.net fetch).
    const packBlob = await (await fetch(VENDOR + "default.zip")).blob();
    const texturePackUrl = URL.createObjectURL(packBlob);

    // Create the engine host, which abstracts away all DOM interactions.
    // Use "once-then-css" sizing mode: ClassiCube's single-threaded nature and
    // fixed initial configuration fit this pattern (per sdl-emscripten.md).
    const engineHost = createEngineHost({
      canvasId: "canvas",
      sizing: "once-then-css",
      attach: host,
      tabIndex: 0,
    });

    // Boot the engine through the platform abstraction.
    // ClassiCube uses the MODULARIZE factory pattern, so the script is loaded
    // and the factory is called by the EngineHost during boot.
    await engineHost.boot({
      scriptUrl: VENDOR + "ClassiCube.js",
      mode: "modularize",
      factoryName: "createClassiCube",
      moduleConfig: {
        ccTexturePackUrl: texturePackUrl,
        locateFile: (path: string) => VENDOR + path,
        print: (t: string) => console.log("[classicube]", t),
        printErr: (t: string) => console.warn("[classicube]", t),
        setStatus: (t: string) => {
          onStatus?.(t || "");
        },
        onAbort: (what: unknown) => {
          throw new Error("classicube aborted: " + what);
        },
      },
    });

    // Grab focus into the canvas after boot completes.
    engineHost.focus();

    const handle: EngineInstanceHandle = { host: engineHost, texturePackUrl };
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
// this instance. The EngineHost teardown handles all cleanup (listeners, canvas,
// state). The wasm heap is released once the last reference drops.
export async function shutdownEngine(): Promise<void> {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;

  try {
    await inst.host.teardown();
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
