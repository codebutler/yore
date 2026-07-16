// DOOM engine wrapper — loads vendor/doom/doom.js (emscripten glue +
// wasm) and binds it to the cb-window's <canvas>. Keeps the wider app
// agnostic to which DOOM port is vendored: today it's
// chocolate-doom-via-cloudflare/doom-wasm, but any emscripten/SDL2 build
// with the same Module shape works.
//
// Two boot modes:
//   - 'local'   : single-player. Engine pulls keyboard from the canvas
//                 directly (SDL2 backend). No external ticcmd injection.
//   - 'netplay' : lockstep. Engine still pulls keys, but emits per-tick
//                 ticcmds via the netcode layer and waits for peers
//                 before advancing. Wired in Phase C.
//
// The vendored glue script (doom.js) is a classic Emscripten output —
// not an ES module — so we load it via a <script> tag and hand it our
// pre-populated Module config. Module reads our preRun to populate the
// in-memory FS with doom1.wad before the engine starts.
//
// DOM-typed driver (js/apps/doom/engine.ts): checked with the real `dom`
// lib by tsconfig.drivers.json (whose `files` list also exempts it from
// the no-DOM gate), zero `any` — see .claude/rules/gui-apps.md's
// ".hostEl() host + driver" seam. This is the wasm-boot half of that seam;
// doom-window.ts (the DOM-owning canvas/picker driver) imports its real
// exported types instead of casting `as unknown as` a local interface.

import { readVfsTree } from "../../wasm-fs/index.js";
import { routeWindowTitle, dropEngineEventListeners } from "../../wasm-canvas.js";
import { releaseSlot } from "../../emscripten-slot.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";
import type { EmscriptenModuleConfig, EmscriptenModuleInstance } from "../../emscripten-types.ts";

const SCRIPT_URL = "vendor/doom/doom.js";
const WAD_URL = "vendor/doom/doom1.wad";

// User WADs (single-player only): .wad files dropped into /Home/Games
// are imported into the wasm FS via the shared js/wasm-fs bridge
// (#201). A recognized full-game IWAD replaces the shareware doom1.wad
// (-iwad); everything else loads as a PWAD (-file). Netplay sticks to
// the shareware WAD so peers always agree on game data.
const USER_WADS_DIR = "/Home/Games";
const IWAD_NAMES = new Set([
  "doom.wad",
  "doom1.wad",
  "doom2.wad",
  "plutonia.wad",
  "tnt.wad",
  "freedoom1.wad",
  "freedoom2.wad",
]);

// Base chocolate-doom args. Netplay callers append
//   -server -wss <stub-url>      (host / chocolate-doom server, UID=1)
//   -connect 1 -wss <stub-url>   (client, connects to server UID=1)
// via bootEngine({ extraArgs: [...] }). The -wss URL doesn't matter —
// our polyfill in net.js intercepts WebSocket construction and routes
// packets over Trystero — but chocolate-doom needs *some* string so
// M_CheckParmWithArgs("-wss", 1) succeeds.
//
// The -iwad arg is prepended per boot (shareware doom1.wad unless a
// user IWAD from /Home/Games takes over — see bootEngine).
//
//   -window           : windowed mode (browser builds ignore -fullscreen
//                       anyway, but spell it out for intent)
//   -nogui            : skip the launcher dialog
//   -nomusic          : until we wire an audio policy that's
//                       deterministic for netplay
//   -2                : 2x scaling factor → SDL window 640×400 (combined
//                       with aspect_ratio_correct=1 in default.cfg →
//                       640×480 4:3). Without this, chocolate-doom asks
//                       SDL to pick a window size from detected screen
//                       dimensions; in wasm that returns junk.
// Audio (SFX + OPL music) works off-thread: the engine runs main() on a worker
// pthread (PROXY_TO_PTHREAD), and SDL2's emscripten audio backend creates its
// AudioContext via MAIN_THREAD_EM_ASM — proxied to the main thread (workers
// have no AudioContext). That required a one-line SDL2 port fix: the
// sample-rate read was a plain EM_ASM_INT that ran on the pthread (where
// Module.SDL2.audioContext is undefined) and hung I_InitSound; it's now
// MAIN_THREAD_EM_ASM_INT like the rest. See vendor/doom/sdl2-audio-pthread.patch.
const BASE_ARGS = ["-window", "-nogui", "-2"];

// DOOM's Module shape — the off-thread PROXY_TO_PTHREAD build exposes SDL2's
// AudioContext + the pthread pool on the resolved instance.
interface DoomModuleInstance extends EmscriptenModuleInstance {
  SDL2?: { audioContext?: AudioContext };
  audioContext?: AudioContext;
  PThread?: { terminateAllThreads?(): void };
}

interface DoomEngineHandle {
  module: DoomModuleInstance;
  canvas: HTMLCanvasElement;
  tick(): void;
  feedKey(): void;
  getFramebuffer(): null;
  pause(): void;
  resume(): void;
  reset(): void;
  destroy(): void;
}

// The window global the MODULARIZE factory attaches itself to.
interface DoomWindowGlobals {
  createDoomModule?(config: EmscriptenModuleConfig): Promise<DoomModuleInstance>;
  ENV?: { TEXTSCREEN_FONT?: string };
  DOOM_CFG_OVERRIDE?: string;
}

let engineHandle: DoomEngineHandle | null = null; // resolved after first bootEngine()
let bootPromise: Promise<DoomEngineHandle> | null = null; // in-flight boot, dedup'd across callers
let factoryScriptPromise: Promise<void> | null = null; // cached load of the MODULARIZE factory script

export function getEngine(): DoomEngineHandle | null {
  return engineHandle;
}

// Fully tear down the wasm so a subsequent bootEngine() starts fresh
// (mode picker re-shows, etc.). Called from index.js' quit when the
// last DOOM window closes.
//
// emscripten's Browser module attaches Module.pauseMainLoop /
// resumeMainLoop unconditionally — *not* via EXPORTED_RUNTIME_METHODS
// (see doom.js:9120-9121). So we CAN halt the rAF tick. The previous
// concern was that `delete window.Module` made "Module is not defined"
// fire from a pending callback — pausing the main loop first eliminates
// that pending callback, so the delete is safe.
//
// Steps:
//   1. Pause main loop (stops the tick → stops game state + render).
//   2. Close the AudioContext (kills sound — main loop alone won't
//      because the ScriptProcessorNode pulls samples independently).
//   3. Detach the canvas listeners SDL2 added (no public API; we use a
//      crude DOM swap: clone the canvas to drop everything).
//   4. Remove the injected <script> tag.
//   5. Drop window.Module + clear module-local state.
// Swallow doom.js-originated errors for `ms` after teardown begins, so the
// async pthread-termination stragglers (see shutdownEngine) don't trip the
// desktop BSOD. Capture phase + stopImmediatePropagation runs before bsod.js's
// bubble-phase listener. Scoped tightly: only doom.js stack frames, only during
// the teardown window — a real in-game error still surfaces.
function suppressEngineTeardownErrors(ms: number): void {
  const fromDoom = (stack: string | undefined, filename: string | undefined) =>
    (typeof stack === "string" && stack.includes("doom.js")) ||
    (typeof filename === "string" && filename.includes("doom.js"));
  const onError = (e: ErrorEvent) => {
    if (fromDoom(e.error?.stack, e.filename)) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  };
  const onReject = (e: PromiseRejectionEvent) => {
    const reason = e.reason as { stack?: string } | undefined;
    if (fromDoom(reason?.stack, undefined)) {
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

export function shutdownEngine(): void {
  if (!engineHandle) return;
  const m = engineHandle.module;

  // Belt-and-suspenders: terminating pthread workers is async (worker.terminate()
  // can't stop a worker mid-op), so a straggler can run one last queued op while
  // its instance is being torn down and throw. With MODULARIZE these are scoped
  // to the dying instance (they DON'T collide with the next launch — that's why
  // we moved to a factory), and the glue's worker catch is patched not to
  // re-throw teardown stragglers (vendor/doom/patch-offthread-glue.mjs). This
  // capture-phase swallow is the final guard so none trips the desktop BSOD.
  suppressEngineTeardownErrors(2500);

  try {
    m.pauseMainLoop?.();
  } catch (e) {
    console.warn("[doom] pauseMainLoop:", e);
  }

  // Terminate THIS instance's pthread pool + main-loop pthread so its workers
  // don't leak (each instance owns its own set; PThread is exported on the
  // module for the off-thread build).
  try {
    m.PThread?.terminateAllThreads?.();
  } catch (e) {
    console.warn("[doom] terminateAllThreads:", e);
  }

  const ac = audioContextOf(m);
  if (ac) {
    try {
      ac.close();
    } catch {
      /* already closed */
    }
  }

  // SDL2's input listeners are attached to canvas + window. Replacing the canvas
  // with a clone drops the canvas-side ones; the window-side ones are dropped by
  // dropEngineEventListeners (they DON'T leak harmlessly — see js/wasm-canvas.js).
  if (engineHandle.canvas?.parentNode) {
    const clone = engineHandle.canvas.cloneNode(false) as HTMLCanvasElement;
    engineHandle.canvas.parentNode.replaceChild(clone, engineHandle.canvas);
  }
  dropEngineEventListeners();

  // No global Module / calledRun / ABORT teardown: each MODULARIZE instance is
  // scope-isolated, so there are no shared globals to reset. The factory script
  // (createDoomModule) stays loaded and is reused by the next launch.
  engineHandle = null;
  bootPromise = null;
  releaseSlot("doom");
}

// resumeEngine is no longer needed — every show() that needs the engine
// boots a fresh one via bootEngine. Kept as a no-op shim because index.js
// still imports it; removing the import is a separate cleanup.
export function resumeEngine(): void {
  /* no-op after full teardown semantics */
}

function audioContextOf(m: DoomModuleInstance): AudioContext | null {
  // SDL2's emscripten port stashes the AudioContext at Module.SDL2.audioContext.
  // Some versions use Module.audioContext directly. Check both.
  return m?.SDL2?.audioContext || m?.audioContext || null;
}

// chocolate-doom (cloudflare port) sizes its SDL window against the
// BROWSER, not against our 640×480 stage: SDL2's emscripten video
// driver reports the desktop display mode from `screen.width/height`
// (the `emscripten_get_screen_size` import), and re-fires window-size
// logic on every browser `resize` event. In a desktop-in-a-page that's
// wrong: a small (or momentarily shrunk) browser window makes the
// engine clamp its game window to 320×240 logical while the canvas
// backing stays 640×480 → the GL viewport lands at [0,0,320,240] and
// the game renders in the bottom-left QUARTER of the canvas, never
// recovering even after the viewport grows back.
//
// We can't rebuild the wasm here, but doom.js is a classic script, so
// its top-level `var` declarations (`wasmImports`, `HEAP32`,
// `ASM_CONSTS`) are patchable globals — and `createWasm()` awaits the
// .wasm network fetch, so patching synchronously after script load is
// guaranteed to land before the import table is snapshotted:
//   1. emscripten_get_screen_size → report the stage as the screen, so
//      SDL's desktop display mode is always exactly our stage.
//   2. emscripten_set_resize_callback_on_thread → no-op. The game
//      window is fixed; SDL must never react to browser resizes.
//   3. The EM_ASM innerWidth/innerHeight thunks (matched by source, not
//      build-specific address) → stage size, for the textscreen's
//      window-dimension autodetect.
// The fake-desktop-size / resize-callback fixes that used to live here as a
// runtime patch of the glue's global `wasmImports` are now baked into the
// MODULARIZE'd glue (vendor/doom/patch-offthread-glue.mjs) — the globals don't
// exist on window under MODULARIZE. SDL finds the shadow-DOM canvas via
// Module.canvas (the element reference), so no specialHTMLTargets registration
// is needed for the software-renderer build.

export interface BootEngineOptions {
  canvas?: HTMLCanvasElement | null;
  stage?: HTMLElement | null;
  extraArgs?: string[];
  useUserWads?: boolean;
}

export async function bootEngine({
  canvas = null,
  stage: _stage = null,
  extraArgs = [],
  useUserWads = false,
}: BootEngineOptions = {}): Promise<DoomEngineHandle> {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const bootCanvas = canvas;

  bootPromise = (async () => {
    // The vendored wasm assumes the canvas has id="canvas" because SDL2's
    // emscripten backend looks it up by id. Our template sets that, but
    // assert here so a future template rename doesn't silently break
    // input routing.
    if (bootCanvas.id !== "doom-canvas" && bootCanvas.id !== "canvas") {
      console.warn("[doom] canvas id is", bootCanvas.id, "— SDL2 input may not route correctly");
    }

    // Fetch the WAD up front. We hand a Uint8Array to Module via preRun
    // (FS.createDataFile) rather than letting emscripten fetch it again
    // — that way the wasm sees the bytes synchronously the moment it
    // initializes its FS, no second round-trip.
    const wadBytes = await fetchWad();

    // User WADs from /Home/Games (single-player boots only). Read up
    // front like the shareware WAD so preRun writes them synchronously.
    // Nested folders are flattened to basenames (chocolate-doom args
    // are flat filenames); duplicates and a redundant doom1.wad skip.
    let userWads: { path: string; bytes: Uint8Array }[] = [];
    if (useUserWads) {
      userWads = await readVfsTree(USER_WADS_DIR, {
        filter: (rel: string) => rel.toLowerCase().endsWith(".wad"),
      }).catch((e: unknown) => {
        console.warn("[doom] /Home/Games WAD import failed:", e);
        return [];
      });
    }
    const seen = new Set(["doom1.wad"]);
    const wadFiles: { name: string; bytes: Uint8Array }[] = [];
    let iwad = "doom1.wad";
    for (const f of userWads) {
      const name = f.path.split("/").pop() as string;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      wadFiles.push({ name, bytes: f.bytes });
      if (iwad === "doom1.wad" && IWAD_NAMES.has(key)) iwad = name;
    }
    // The shareware IWAD hard-refuses -file ("You cannot -file with the
    // shareware version. Register!" → engine exits before V_Init), so
    // PWADs only ride along when a full-game user IWAD took over.
    let pwads: string[] = [];
    if (iwad !== "doom1.wad") {
      pwads = wadFiles.filter((f) => !IWAD_NAMES.has(f.name.toLowerCase())).map((f) => f.name);
      console.log("[doom] using IWAD from /Home/Games:", iwad);
      if (pwads.length) console.log("[doom] loading PWADs from /Home/Games:", pwads.join(", "));
    } else if (wadFiles.length) {
      console.warn(
        "[doom] PWADs in /Home/Games ignored — the shareware IWAD can't -file.",
        "Drop a full-game IWAD (doom.wad, doom2.wad, …) alongside them.",
      );
    }

    // Module config matches the shape the upstream index.html uses, with our
    // canvas substituted. INVOKE_RUN=1, so the runtime auto-runs main() with
    // Module.arguments as argv. The MODULARIZE factory promise resolves once the
    // runtime is initialized, so that await is the boot gate (no separate
    // onRuntimeInitialized dance needed).
    const args = [
      "-iwad",
      iwad,
      ...BASE_ARGS,
      ...(pwads.length ? ["-file", ...pwads] : []),
      ...extraArgs,
    ];
    const Module: EmscriptenModuleConfig = {
      canvas: bootCanvas,
      arguments: args,
      // The emscripten glue is hardcoded to fetch `websockets-doom.wasm`
      // (its build-time output name). build.sh renames the artifact to
      // doom.wasm; this locateFile callback rewrites the path so the
      // rename is invisible to the glue.
      locateFile: (path: string, prefix: string) => {
        if (path === "websockets-doom.wasm") return "vendor/doom/doom.wasm";
        return prefix + path;
      },
      preRun: () => {
        // FS is attached by the runtime before preRun fires (see
        // EmscriptenModuleConfig's doc comment) — non-null by contract here.
        const FS = Module.FS!;
        FS.createDataFile("/", "doom1.wad", wadBytes, true, false);
        // Only the WADs actually referenced by args — unused bytes
        // would just bloat MEMFS.
        for (const f of wadFiles) {
          if (f.name !== iwad && !pwads.includes(f.name)) continue;
          FS.createDataFile("/", f.name, f.bytes, true, false);
        }
        // default.cfg pre-seed:
        //   aspect_ratio_correct=1 — with `-2`, builds a 640×480 (4:3)
        //     SDL window instead of 640×400 (8:5). Matches the
        //     original DOOM pixel aspect (CRTs stretched 320×200 to
        //     fill 4:3).
        //
        // NOTES on things that don't work / didn't fix bugs:
        //   integer_scaling=1 — forces nearest at the final blit, but
        //     breaks chocolate-doom's upscale chain: SDL_RenderSet-
        //     IntegerScale does a 1:1 copy of the intermediate texture
        //     (1280×800), showing only its top-left ¼ in the canvas.
        //   force_software_renderer=1 — bypasses SDL's WebGL path but
        //     doesn't fix the MP rendering bug below, so leave WebGL.
        //   screenblocks=11 — full-screen 3D viewport. Doesn't fix MP.
        //
        // KNOWN BUG: 3D viewport sometimes renders mostly black with
        // one tiny fragment visible while the HUD renders fine.
        // Suspected to be chocolate-doom net-init state. Use the
        // window.doomTry(...) harness defined below to compare configs.
        //
        // Override default.cfg from window.DOOM_CFG_OVERRIDE if set,
        // so the test harness can swap configs without code edits.
        // force_software_renderer is REQUIRED off-thread: main() runs on a
        // worker pthread (PROXY_TO_PTHREAD), and SDL2's *accelerated* renderer
        // creates its GL context via EGL — whose emscripten implementation
        // unconditionally proxies eglCreateContext back to the main thread,
        // where the canvas has been transferred to the pthread (so getContext
        // throws). The software renderer instead blits via a 2D putImageData
        // EM_ASM on Module.canvas, which ON THE PTHREAD is the transferred
        // OffscreenCanvas — so rendering stays on the worker thread, no EGL.
        const g = window as unknown as DoomWindowGlobals;
        const cfg =
          g.DOOM_CFG_OVERRIDE || "aspect_ratio_correct      1\nforce_software_renderer    1\n";
        FS.createDataFile("/", "default.cfg", cfg, true, true);
        // Force chocolate-doom's textscreen (the netplay waiting-for-
        // players dialog) to use the 8×16 "normal" font. Without this
        // it autodetects high-DPI from window dimensions × DPR and
        // picks the 16×32 "large" font, which renders an 80×25 char
        // grid at 1280×800 logical pixels — way bigger than our 640×480
        // canvas, so the dialog gets clipped + appears zoomed in.
        // `normal` keeps the textscreen at 640×400 with a tiny vertical
        // letterbox. doom.js is a top-level script, so its `var ENV`
        // declaration lands on globalThis — we can mutate it here.
        if (g.ENV) g.ENV.TEXTSCREEN_FONT = "normal";
      },
      print: (text: string) => console.log("[doom]", text),
      printErr: (text: string) => console.warn("[doom]", text),
      setStatus: () => {}, // suppress emscripten's "Preparing..." noise
      monitorRunDependencies: () => {},
    };

    // Off-thread DOOM is built with -sMODULARIZE: doom.js defines a factory
    // `createDoomModule(config) -> Promise<Module>` instead of leaking a global
    // `Module` + engine internals. Each launch calls the factory for a FRESH,
    // SCOPE-ISOLATED instance — the ONLY way relaunch works with PROXY_TO_PTHREAD
    // (the old classic-script model re-evaluated shared globals, so a second
    // launch's HEAP/SDL2/Module collided with the first's still-terminating
    // pthread workers → black screen + BSOD). The factory mutates the passed
    // config into the Module and resolves it once the runtime is initialized.
    await loadFactoryScript(SCRIPT_URL);
    const g = window as unknown as DoomWindowGlobals;
    if (!g.createDoomModule) throw new Error("doom: createDoomModule missing after load");
    const instance = await g.createDoomModule(Module);
    // Route SDL_SetWindowTitle to the cb-window titlebar, not the
    // browser tab (see routeWindowTitle in js/wasm-canvas.js).
    routeWindowTitle(bootCanvas, { format: (t: string) => t || "DOOM" });

    engineHandle = {
      module: instance,
      canvas: bootCanvas,
      // Phase B/C will replace these with real implementations that
      // hook into doomgeneric's tick boundary. For now they're no-ops
      // so callers can write against the surface today.
      tick() {
        /* runs internally; emscripten loop */
      },
      feedKey() {
        /* SDL2 captures keys via the canvas */
      },
      getFramebuffer() {
        return null; /* Phase B: read from Module.HEAPU8 */
      },
      pause() {
        /* Phase B: gate the main loop */
      },
      resume() {
        /* Phase B */
      },
      reset() {
        /* Phase B/C: rebind seed + restart */
      },
      destroy() {
        shutdownEngine();
      },
    };

    // Canvas needs focus for SDL2's emscripten key handling to fire.
    // Initial focus + a focus-grabbing handler on ANY pointer activity
    // inside the cb-window. Without that second piece, clicks on the
    // window chrome (titlebar, body padding around the canvas) pull
    // focus off the canvas and arrows/letters mysteriously stop
    // working until the user clicks back on the canvas itself.
    bootCanvas.focus();
    // The canvas lives inside the cb-window's shadow root (isolated apps
    // mount their body into a shadow on cb-body), so closest() can't walk
    // out to the cb-window directly. Cross the boundary via the canvas's
    // root host (the cb-body), then closest() from light DOM finds the
    // window. Falls back to a plain closest() for the non-isolated case.
    const canvasRoot = bootCanvas.getRootNode() as ShadowRoot | Document;
    const rootHost = "host" in canvasRoot ? canvasRoot.host : null;
    const win = ((rootHost as Element | null) || bootCanvas).closest(WINDOW_SEL);
    if (win) {
      const refocus = () => {
        // activeElement on `document` only ever resolves to the shadow
        // HOST when focus is inside a shadow root — compare against the
        // canvas's own root's activeElement so we don't endlessly refocus.
        if (bootCanvas.isConnected && canvasRoot.activeElement !== bootCanvas) {
          bootCanvas.focus({ preventScroll: true });
        }
      };
      win.addEventListener("pointerdown", refocus, true);
      win.addEventListener("mousedown", refocus, true);
      win.addEventListener("focusin", refocus, true);
    }
    return engineHandle;
  })().catch((err: unknown) => {
    bootPromise = null; // allow retry after failure
    throw err;
  });

  return bootPromise;
}

async function fetchWad(): Promise<Uint8Array> {
  const res = await fetch(WAD_URL);
  if (!res.ok) throw new Error("doom: WAD fetch failed (" + res.status + " " + WAD_URL + ")");
  return new Uint8Array(await res.arrayBuffer());
}

// Load doom.js ONCE per session: it's a -sMODULARIZE factory, so the global
// `createDoomModule` is reusable across launches (each call makes a fresh,
// isolated instance). No cache-bust, no re-eval — that's the whole point of
// MODULARIZE for relaunch. Cached so concurrent/repeat launches share it.
function loadFactoryScript(url: string): Promise<void> {
  const g = window as unknown as DoomWindowGlobals;
  if (g.createDoomModule) return Promise.resolve();
  return (factoryScriptPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      factoryScriptPromise = null;
      reject(new Error("doom: script load failed (" + url + ")"));
    };
    document.head.appendChild(s);
  }));
}
