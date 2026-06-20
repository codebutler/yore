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

import { readVfsTree } from "../../wasm-fs/index.js";
import { routeWindowTitle, dropEngineEventListeners } from "../../wasm-canvas.js";
import { releaseSlot } from "../../emscripten-slot.js";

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
const BASE_ARGS = ["-window", "-nogui", "-nomusic", "-2"];

let engineHandle = null; // resolved after first bootEngine()
let bootPromise = null; // in-flight boot, dedup'd across callers
let loadedScript = null; // <script> tag we injected; nullable after teardown

export function getEngine() {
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
export function shutdownEngine() {
  if (!engineHandle) return;
  const m = engineHandle.module;

  try {
    m.pauseMainLoop?.();
  } catch (e) {
    console.warn("[doom] pauseMainLoop:", e);
  }

  const ac = audioContextOf(m);
  if (ac) {
    try {
      ac.close();
    } catch {}
  }

  // SDL2's input listeners are attached to canvas + window. Replacing
  // the canvas with a clone drops the canvas-side ones; the window-side
  // ones are dropped below by dropEngineEventListeners (they DON'T leak
  // harmlessly — see js/wasm-canvas.js).
  if (engineHandle.canvas?.parentNode) {
    const clone = engineHandle.canvas.cloneNode(false);
    engineHandle.canvas.parentNode.replaceChild(clone, engineHandle.canvas);
  }

  if (loadedScript?.parentNode) loadedScript.parentNode.removeChild(loadedScript);
  loadedScript = null;

  if (window.Module === m) {
    // Drop the leaked window/document SDL listeners before another engine
    // reuses these globals (see js/wasm-canvas.js).
    dropEngineEventListeners();
    try {
      delete window.Module;
    } catch {
      window.Module = undefined;
    }
  }
  engineHandle = null;
  bootPromise = null;
  releaseSlot("doom");
}

// resumeEngine is no longer needed — every show() that needs the engine
// boots a fresh one via bootEngine. Kept as a no-op shim because index.js
// still imports it; removing the import is a separate cleanup.
export function resumeEngine() {
  /* no-op after full teardown semantics */
}

function audioContextOf(m) {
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
// Fixed fake desktop the engine "runs on". Comfortably larger than the
// 640×480 game window — chocolate-doom's AdjustWindowSize halves the
// window down to 320×240 if the desktop doesn't have spare room.
const FAKE_SCREEN_W = 1920;
const FAKE_SCREEN_H = 1080;

function patchGlueScreenSize(canvas) {
  const g = /** @type {any} */ (window);
  if (g.wasmImports) {
    g.wasmImports.emscripten_get_screen_size = (wPtr, hPtr) => {
      // Read HEAP32 at call time — emscripten reassigns the global on
      // memory growth.
      g.HEAP32[wPtr >> 2] = FAKE_SCREEN_W;
      g.HEAP32[hPtr >> 2] = FAKE_SCREEN_H;
    };
    g.wasmImports.emscripten_set_resize_callback_on_thread = () => 0;
  } else {
    console.warn("[doom] wasmImports not found — screen-size patch skipped");
  }
  // SDL2's html5 helpers (set/get canvas element size, element CSS
  // size) resolve their target with document.querySelector("#canvas"),
  // which can NEVER find our canvas — it lives in the cb-window's
  // shadow root under id "doom-canvas". Every call returned -4
  // (UNKNOWN_TARGET), so SDL's canvas size and its internal window
  // size silently desynced. specialHTMLTargets is the glue's escape
  // hatch: string keys resolve before the querySelector fallback.
  if (g.specialHTMLTargets) {
    g.specialHTMLTargets["#canvas"] = canvas;
    g.specialHTMLTargets["#doom-canvas"] = canvas;
    g.specialHTMLTargets["canvas"] = canvas;
  }
  const consts = g.ASM_CONSTS;
  if (consts) {
    for (const addr of Object.keys(consts)) {
      const src = String(consts[addr]);
      if (src.includes("window.innerWidth")) consts[addr] = () => FAKE_SCREEN_W;
      else if (src.includes("window.innerHeight")) consts[addr] = () => FAKE_SCREEN_H;
    }
  }
}

export async function bootEngine({
  canvas = null,
  stage: _stage = null,
  extraArgs = [],
  useUserWads = false,
} = {}) {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");

  bootPromise = (async () => {
    // The vendored wasm assumes the canvas has id="canvas" because SDL2's
    // emscripten backend looks it up by id. Our template sets that, but
    // assert here so a future template rename doesn't silently break
    // input routing.
    if (canvas.id !== "doom-canvas" && canvas.id !== "canvas") {
      console.warn("[doom] canvas id is", canvas.id, "— SDL2 input may not route correctly");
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
    let userWads = [];
    if (useUserWads) {
      userWads = await readVfsTree(USER_WADS_DIR, {
        filter: (rel) => rel.toLowerCase().endsWith(".wad"),
      }).catch((e) => {
        console.warn("[doom] /Home/Games WAD import failed:", e);
        return [];
      });
    }
    const seen = new Set(["doom1.wad"]);
    const wadFiles = [];
    let iwad = "doom1.wad";
    for (const f of userWads) {
      const name = f.path.split("/").pop();
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      wadFiles.push({ name, bytes: f.bytes });
      if (iwad === "doom1.wad" && IWAD_NAMES.has(key)) iwad = name;
    }
    // The shareware IWAD hard-refuses -file ("You cannot -file with the
    // shareware version. Register!" → engine exits before V_Init), so
    // PWADs only ride along when a full-game user IWAD took over.
    let pwads = [];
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

    // Module config matches the shape the upstream index.html uses,
    // with our canvas substituted. We DON'T set noInitialRun: true —
    // the upstream index.html only does that because its `callMain` is
    // in the same <script> scope; ours isn't (callMain is local to
    // doom.js, never exported on Module). Letting the runtime auto-run
    // main with `Module.arguments` as argv is the only path that works
    // without patching the glue.
    let ready;
    const readyPromise = new Promise((resolve, reject) => {
      ready = { resolve, reject };
      // Belt-and-suspenders timeout — if the wasm never initializes the
      // UI feedback is the placeholder; surface a console error instead
      // of hanging forever.
      setTimeout(() => reject(new Error("doom: wasm runtime never initialized")), 30_000);
    });

    const args = [
      "-iwad",
      iwad,
      ...BASE_ARGS,
      ...(pwads.length ? ["-file", ...pwads] : []),
      ...extraArgs,
    ];
    const Module = {
      canvas,
      arguments: args,
      // The emscripten glue is hardcoded to fetch `websockets-doom.wasm`
      // (its build-time output name). build.sh renames the artifact to
      // doom.wasm; this locateFile callback rewrites the path so the
      // rename is invisible to the glue.
      locateFile: (path, prefix) => {
        if (path === "websockets-doom.wasm") return "vendor/doom/doom.wasm";
        return prefix + path;
      },
      preRun: () => {
        Module.FS.createDataFile("/", "doom1.wad", wadBytes, true, false);
        // Only the WADs actually referenced by args — unused bytes
        // would just bloat MEMFS.
        for (const f of wadFiles) {
          if (f.name !== iwad && !pwads.includes(f.name)) continue;
          Module.FS.createDataFile("/", f.name, f.bytes, true, false);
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
        const cfg =
          (typeof window !== "undefined" && window.DOOM_CFG_OVERRIDE) ||
          "aspect_ratio_correct      1\n";
        Module.FS.createDataFile("/", "default.cfg", cfg, true, true);
        // Force chocolate-doom's textscreen (the netplay waiting-for-
        // players dialog) to use the 8×16 "normal" font. Without this
        // it autodetects high-DPI from window dimensions × DPR and
        // picks the 16×32 "large" font, which renders an 80×25 char
        // grid at 1280×800 logical pixels — way bigger than our 640×480
        // canvas, so the dialog gets clipped + appears zoomed in.
        // `normal` keeps the textscreen at 640×400 with a tiny vertical
        // letterbox. doom.js is a top-level script, so its `var ENV`
        // declaration lands on globalThis — we can mutate it here.
        if (typeof globalThis.ENV === "object") {
          globalThis.ENV.TEXTSCREEN_FONT = "normal";
        }
      },
      // Fires after wasm instantiates but BEFORE the runtime auto-calls
      // main (see doom.js:9770-9771). Our resolve() unblocks bootEngine;
      // the runtime then runs main(argc, argv) with Module.arguments.
      onRuntimeInitialized: () => {
        ready.resolve();
      },
      print: (text) => console.log("[doom]", text),
      printErr: (text) => console.warn("[doom]", text),
      setStatus: () => {}, // suppress emscripten's "Preparing..." noise
      monitorRunDependencies: () => {},
    };

    // Make Module visible to the classic script before it loads — most
    // emscripten outputs read `window.Module` at top level.
    window.Module = Module;

    await loadClassicScript(SCRIPT_URL);
    patchGlueScreenSize(canvas);
    // Route SDL_SetWindowTitle to the cb-window titlebar, not the
    // browser tab (see routeWindowTitle in js/wasm-canvas.js).
    routeWindowTitle(canvas, { format: (t) => t || "DOOM" });
    await readyPromise;

    engineHandle = {
      module: Module,
      canvas,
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
        try {
          Module._free?.(0);
        } catch {}
        if (window.Module === Module) delete window.Module;
        engineHandle = null;
      },
    };

    // Canvas needs focus for SDL2's emscripten key handling to fire.
    // Initial focus + a focus-grabbing handler on ANY pointer activity
    // inside the cb-window. Without that second piece, clicks on the
    // window chrome (titlebar, body padding around the canvas) pull
    // focus off the canvas and arrows/letters mysteriously stop
    // working until the user clicks back on the canvas itself.
    canvas.focus();
    // The canvas lives inside the cb-window's shadow root (isolated apps
    // mount their body into a shadow on cb-body), so closest() can't walk
    // out to the cb-window directly. Cross the boundary via the canvas's
    // root host (the cb-body), then closest() from light DOM finds the
    // window. Falls back to a plain closest() for the non-isolated case.
    const canvasRoot = /** @type {any} */ (canvas.getRootNode());
    const win = (canvasRoot.host || canvas).closest("cb-window");
    if (win) {
      const refocus = (_e) => {
        // activeElement on `document` only ever resolves to the shadow
        // HOST when focus is inside a shadow root — compare against the
        // canvas's own root's activeElement so we don't endlessly refocus.
        if (canvas.isConnected && canvasRoot.activeElement !== canvas) {
          canvas.focus({ preventScroll: true });
        }
      };
      win.addEventListener("pointerdown", refocus, true);
      win.addEventListener("mousedown", refocus, true);
      win.addEventListener("focusin", refocus, true);
    }
    return engineHandle;
  })().catch((err) => {
    bootPromise = null; // allow retry after failure
    throw err;
  });

  return bootPromise;
}

async function fetchWad() {
  const res = await fetch(WAD_URL);
  if (!res.ok) throw new Error("doom: WAD fetch failed (" + res.status + " " + WAD_URL + ")");
  return new Uint8Array(await res.arrayBuffer());
}

function loadClassicScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    // Bust the per-session module cache so a re-load (after shutdown +
    // re-launch) actually re-executes doom.js with a fresh closure
    // instead of pulling the parsed-and-cached version. The dev-server
    // already sends no-store, but classic <script> caching is messier.
    s.src = url + "?t=" + Date.now();
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("doom: script load failed (" + url + ")"));
    document.head.appendChild(s);
    loadedScript = s; // remembered so shutdownEngine() can detach it
  });
}
