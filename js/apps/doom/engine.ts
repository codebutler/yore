// DOOM engine wrapper — loads vendor/doom/doom.js (emscripten glue +
// wasm) and binds it to the window's canvas via `sdk/platform/engine-host.ts`.
// Keeps the wider app agnostic to which DOOM port is vendored: today it's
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
// not an ES module — so `EngineHost.boot()` loads it via a `<script>` tag
// and hands it our pre-populated Module config. Module reads our preRun to
// populate the in-memory FS with doom1.wad before the engine starts.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Everything element/glue-DOM (canvas creation,
// specialHTMLTargets/getElementById wiring, the boot-time focus grab +
// refocus guard, window-title routing, and the full teardown choreography)
// lives in `sdk/platform/engine-host.ts` now — see its module header for
// the exact mapping off the old DOM-typed engine.ts. What remains here is
// wad/VFS data, Module config VALUES (plain functions, no DOM), and the
// engine-level boot/shutdown state machine.

import { readVfsTree } from "../../wasm-fs/index.ts";
import { releaseSlot } from "../../emscripten-slot.ts";
import {
  readWindowString,
  setGlueEnv,
  type EngineHost,
  type EngineBridge,
} from "../../../sdk/platform/engine-host.ts";

const SCRIPT_URL = "vendor/doom/doom.js";
const WAD_URL = "vendor/doom/doom1.wad";
const FACTORY_NAME = "createDoomModule";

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

// chocolate-doom (cloudflare port) used to size its SDL window against the
// BROWSER, not against our 640×480 stage: SDL2's emscripten video driver
// reports the desktop display mode from `screen.width/height`, and re-fires
// window-size logic on every browser `resize` event — wrong in a
// desktop-in-a-page, where a small (or momentarily shrunk) browser window
// would clamp the game viewport to a corner quarter of the canvas. The
// fake-desktop-size / no-op-resize-callback fixes for this are baked into
// the vendored, MODULARIZE'd glue (vendor/doom/patch-offthread-glue.mjs) —
// SDL resolves the canvas via `Module.canvas` (the element reference
// EngineHost.boot() injects), not a selector lookup, so no
// specialHTMLTargets registration is actually load-bearing for this build
// (EngineHost still registers it unconditionally as a harmless, generic
// no-op for builds that DO need it — see its module header).

// DOOM's Module shape — the off-thread PROXY_TO_PTHREAD build exposes the
// pthread pool on the resolved instance (SDL2's AudioContext is also there,
// but audio-context close is now a generic, engine-agnostic step inside
// `EngineHost.teardown()` — this file no longer reads it). Defined locally
// (not imported from js/emscripten-types.ts, whose `canvas?: HTMLCanvasElement`
// field is a DOM type) so this DOM-free file never pulls one in.
interface DoomFS {
  createDataFile(
    parent: string,
    name: string,
    data: Uint8Array | string,
    canRead: boolean,
    canWrite: boolean,
  ): void;
}
interface DoomModuleInstance {
  FS: DoomFS;
  PThread?: { terminateAllThreads?(): void };
}

interface DoomEngineHandle {
  module: DoomModuleInstance;
  host: EngineHost;
  tick(): void;
  feedKey(): void;
  getFramebuffer(): null;
  pause(): void;
  resume(): void;
  reset(): void;
  destroy(): void;
}

let engineHandle: DoomEngineHandle | null = null; // resolved after first bootEngine()
let bootPromise: Promise<DoomEngineHandle> | null = null; // in-flight boot, dedup'd across callers

export function getEngine(): DoomEngineHandle | null {
  return engineHandle;
}

// Fully tear down the wasm so a subsequent bootEngine() starts fresh
// (mode picker re-shows, etc.). Called from the driver's teardown() when
// the DOOM window closes.
export async function shutdownEngine(): Promise<void> {
  if (!engineHandle) return;
  const { module, host } = engineHandle;

  // Belt-and-suspenders: terminating pthread workers is async
  // (worker.terminate() can't stop a worker mid-op), so a straggler can run
  // one last queued op while its instance is being torn down and throw.
  // With MODULARIZE these are scoped to the dying instance (they DON'T
  // collide with the next launch), and the glue's worker catch is patched
  // not to re-throw teardown stragglers (vendor/doom/patch-offthread-glue.mjs).
  // `EngineHost.teardown`'s error-suppression window is the final guard so
  // none trips the desktop BSOD.
  await host.teardown({
    suppressErrorsMatching: "doom.js",
    suppressErrorsMs: 2500,
    beforeTeardown: () => {
      // Terminate THIS instance's pthread pool + main-loop pthread so its
      // workers don't leak (each instance owns its own set; PThread is
      // exported on the module for the off-thread build).
      module.PThread?.terminateAllThreads?.();
    },
  });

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

export interface BootEngineOptions {
  /** The engine-host driving the canvas + glue lifecycle — built once by
   *  doom-window.ts at driver-construction time. */
  host: EngineHost;
  extraArgs?: string[];
  useUserWads?: boolean;
}

export async function bootEngine({
  host,
  extraArgs = [],
  useUserWads = false,
}: BootEngineOptions): Promise<DoomEngineHandle> {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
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

    // Module config matches the shape the upstream index.html uses (minus
    // `canvas` — EngineHost.boot() injects that). INVOKE_RUN=1, so the
    // runtime auto-runs main() with Module.arguments as argv; the
    // MODULARIZE factory promise resolves once the runtime is initialized,
    // so that await is the boot gate (no separate onRuntimeInitialized
    // dance needed).
    const args = [
      "-iwad",
      iwad,
      ...BASE_ARGS,
      ...(pwads.length ? ["-file", ...pwads] : []),
      ...extraArgs,
    ];
    const moduleConfig: Record<string, unknown> = {
      arguments: args,
      // The emscripten glue is hardcoded to fetch `websockets-doom.wasm`
      // (its build-time output name). build.sh renames the artifact to
      // doom.wasm; this locateFile callback rewrites the path so the
      // rename is invisible to the glue.
      locateFile: (path: string, prefix: string) =>
        path === "websockets-doom.wasm" ? "vendor/doom/doom.wasm" : prefix + path,
      preRun: () => {
        // FS is attached by the runtime before preRun fires (see
        // sdk/platform/engine-host.ts's boot() — it mutates this SAME
        // object in place, so the runtime-attached FS lands here too).
        const FS = moduleConfig.FS as DoomFS;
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
        // Suspected to be chocolate-doom net-init state.
        //
        // Override default.cfg from window.DOOM_CFG_OVERRIDE if set, so a
        // test harness can swap configs without code edits.
        // force_software_renderer is REQUIRED off-thread: main() runs on a
        // worker pthread (PROXY_TO_PTHREAD), and SDL2's *accelerated*
        // renderer creates its GL context via EGL — whose emscripten
        // implementation unconditionally proxies eglCreateContext back to
        // the main thread, where the canvas has been transferred to the
        // pthread (so getContext throws). The software renderer instead
        // blits via a 2D putImageData EM_ASM on Module.canvas, which ON THE
        // PTHREAD is the transferred OffscreenCanvas — so rendering stays
        // on the worker thread, no EGL.
        const cfg =
          readWindowString("DOOM_CFG_OVERRIDE") ||
          "aspect_ratio_correct      1\nforce_software_renderer    1\n";
        FS.createDataFile("/", "default.cfg", cfg, true, true);
        // Force chocolate-doom's textscreen (the netplay waiting-for-
        // players dialog) to use the 8×16 "normal" font. Without this
        // it autodetects high-DPI from window dimensions × DPR and
        // picks the 16×32 "large" font, which renders an 80×25 char
        // grid at 1280×800 logical pixels — way bigger than our 640×480
        // canvas, so the dialog gets clipped + appears zoomed in.
        // `normal` keeps the textscreen at 640×400 with a tiny vertical
        // letterbox.
        setGlueEnv("TEXTSCREEN_FONT", "normal");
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
    // pthread workers → black screen + BSOD).
    const bridge: EngineBridge = await host.boot({
      scriptUrl: SCRIPT_URL,
      moduleConfig,
      mode: "modularize",
      factoryName: FACTORY_NAME,
      // Route SDL_SetWindowTitle to the yore-window titlebar, not the
      // browser tab.
      windowTitle: { format: (t: string) => t || "DOOM" },
    });
    const module = bridge.instance as DoomModuleInstance;

    engineHandle = {
      module,
      host,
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
        void shutdownEngine();
      },
    };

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
