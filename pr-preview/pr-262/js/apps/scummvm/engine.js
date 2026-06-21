// ScummVM engine wrapper — loads vendor/scummvm/scummvm.js (emscripten
// glue + wasm) and binds it to the cb-window's <canvas>. Modeled on
// js/apps/doom/engine.js; differences:
//
//  - Boots into ScummVM's real launcher GUI with all three bundled
//    games pre-registered: game data is fetched up front, written into
//    MEMFS at /games/<id>, and a default scummvm.ini with the three
//    targets is seeded on first run (the ini lives on the persistent
//    mount, so launcher/options tweaks survive).
//  - Saves persist: /saves is an IDBFS mount (the vendored build links
//    -lidbfs.js). We restore it before main runs and flush it on a
//    timer + at shutdown.
//  - The upstream --pre-js resets Module.arguments from location.hash,
//    so we boot with noInitialRun and call Module.callMain(args)
//    ourselves (callMain is in EXPORTED_RUNTIME_METHODS).
//  - User-supplied games: /Home/Games (created on first launch) is
//    imported read-only into MEMFS at /vfs via the shared js/wasm-fs
//    bridge (#201), so the launcher's "Add Game…" browser can see
//    files dropped there with Filer. Registration persists for free —
//    scummvm.ini lives on the IDBFS /saves mount — and the /vfs paths
//    stay valid because the import re-runs on every boot. Note the
//    vendored build only compiles the sky/queen/lure engines, so only
//    games those engines run can actually be added today.

import { GAMES } from "./games.js";
import { readVfsTree, writeTree } from "../../wasm-fs/index.js";
import {
  adaptShadowCanvas,
  installCanvasRefocus,
  routeWindowTitle,
  dropEngineEventListeners,
} from "../../wasm-canvas.js";
import { releaseSlot } from "../../emscripten-slot.js";

// VFS folder users drop game data into; mirrored to /vfs in the wasm.
const USER_GAMES_DIR = "/Home/Games";

const VENDOR_BASE = "vendor/scummvm/";
const SCRIPT_URL = VENDOR_BASE + "scummvm.js";

// Support files ScummVM expects at DATA_PATH (/data), trimmed to what
// the three bundled engines + the GUI need. Sizes are baked in for
// launch-progress accuracy (build.sh keeps them in sync — they're only
// used for the progress denominator).
const DATA_FILES = [
  ["scummclassic.zip", 15872],
  ["scummmodern.zip", 64149],
  ["scummremastered.zip", 92714], // the default GUI theme
  ["helpdialog.zip", 207764],
  ["gui-icons.dat", 3300128], // launcher grid-view game artwork
  ["sky.cpt", 419427], // Beneath a Steel Sky control data
  ["queen.tbl", 1100505], // FOTAQ resource table
  ["lure.dat", 769120], // Lure of the Temptress engine data
];
const DATA_BYTES = DATA_FILES.reduce((n, [, b]) => n + Number(b), 0);

// First-run scummvm.ini: registers the three bundled games so the
// launcher lists them. Only written when /saves/scummvm.ini doesn't
// exist — after that ScummVM owns the file and user tweaks persist.
function defaultIni() {
  let ini = "[scummvm]\n";
  for (const g of GAMES) {
    ini +=
      "\n[" +
      g.id +
      "]\nengineid=" +
      g.id +
      "\ngameid=" +
      g.id +
      "\ndescription=" +
      g.label +
      "\npath=/games/" +
      g.id +
      "\n";
  }
  return ini;
}

let engineHandle = null; // resolved after first bootEngine()
let bootPromise = null; // in-flight boot, dedup'd across callers
let loadedScript = null; // injected <script>; nullable after teardown
let saveSyncTimer = 0; // periodic IDBFS flush
let syncInFlight = false;
let removeIdShim = null; // restores document.getElementById after teardown

// ScummVM's own EM_JS helpers (toggleFullscreen, autoResumeAudioContext)
// look the canvas up via document.getElementById("canvas"), which can't
// see into the cb-window's shadow root — enabling fullscreen from the
// GUI threw a TypeError *after* SDL had already resized its window to
// the whole browser viewport, leaving the display cut off in the fixed
// 640×480 stage. Nothing on the page uses the id "canvas", so shim the
// lookup while the engine is alive. (specialHTMLTargets doesn't help
// here — these helpers are ScummVM's, not emscripten's event code.)
function installCanvasIdShim(canvas) {
  const proto = Document.prototype.getElementById;
  document.getElementById = function (id) {
    return id === "canvas" ? canvas : proto.call(this, id);
  };
  removeIdShim = () => {
    delete (/** @type {any} */ (document).getElementById); // falls back to the prototype
    removeIdShim = null;
  };
}

export function getEngine() {
  return engineHandle;
}

// Flush MEMFS → IndexedDB. Cheap when nothing changed (IDBFS diffs
// timestamps), so a dumb timer is fine.
function syncSaves(m, done) {
  if (syncInFlight) {
    done?.();
    return;
  }
  syncInFlight = true;
  try {
    m.FS.syncfs(false, (err) => {
      syncInFlight = false;
      if (err) console.warn("[scummvm] save sync failed:", err);
      done?.();
    });
  } catch (e) {
    syncInFlight = false;
    console.warn("[scummvm] save sync threw:", e);
    done?.();
  }
}

// Fully tear down the wasm so a subsequent bootEngine() starts fresh.
// Same steps as DOOM's shutdownEngine, plus a final save flush before
// the FS goes away.
export function shutdownEngine() {
  if (!engineHandle) return;
  const m = engineHandle.module;

  if (saveSyncTimer) {
    clearInterval(saveSyncTimer);
    saveSyncTimer = 0;
  }
  try {
    m.pauseMainLoop?.();
  } catch (e) {
    console.warn("[scummvm] pauseMainLoop:", e);
  }
  // Best-effort final flush. Fire-and-forget: the IndexedDB transaction
  // survives the rest of the teardown.
  try {
    syncSaves(m, null);
  } catch {}

  const ac = m?.SDL2?.audioContext || m?.audioContext || null;
  if (ac) {
    try {
      ac.close();
    } catch {}
  }

  // Replacing the canvas with a clone drops SDL2's canvas-side input
  // listeners; window-side ones are dropped below by
  // dropEngineEventListeners (see js/wasm-canvas.js).
  if (engineHandle.canvas?.parentNode) {
    const clone = engineHandle.canvas.cloneNode(false);
    engineHandle.canvas.parentNode.replaceChild(clone, engineHandle.canvas);
  }

  if (loadedScript?.parentNode) loadedScript.parentNode.removeChild(loadedScript);
  loadedScript = null;
  removeIdShim?.();

  if (window.Module === m) {
    // Drop the leaked window/document SDL listeners before another engine
    // reuses these globals (see js/wasm-canvas.js).
    dropEngineEventListeners();
    // ScummVM schedules its OSystem timers through the glue's
    // Browser.safeSetTimeout; any still pending after teardown would
    // re-enter the wasm via the global Module binding deleted below →
    // "ReferenceError: Module is not defined". callUserCallback gates
    // on the glue's global ABORT — trip it so stale timers no-op.
    // (Guarded by the Module identity check: if another emscripten app
    // has since loaded its glue, the globals are theirs, leave them.)
    /** @type {any} */ (window).ABORT = true;
    // The glue declares `var calledRun;` with no initializer, so
    // re-evaluating the script on relaunch inherits this instance's
    // true and doRun() bails — the second boot then hangs at "wasm
    // runtime never initialized". Reset it with the other globals.
    /** @type {any} */ (window).calledRun = false;
    try {
      delete window.Module;
    } catch {
      window.Module = undefined;
    }
  }
  engineHandle = null;
  bootPromise = null;
  releaseSlot("scummvm");
}

// Fetch one file with byte-granular progress.
async function fetchFile(url, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("fetch failed: " + url + " (" + res.status + ")");
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onBytes?.(buf.byteLength);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    onBytes?.(value.byteLength);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export async function bootEngine({ canvas = null, onProgress = null } = {}) {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");

  bootPromise = (async () => {
    // Fetch every bundled game + ScummVM's /data support set up front
    // so preRun can write them synchronously into MEMFS.
    let received = 0;
    const total = GAMES.reduce((n, g) => n + g.bytes, 0) + DATA_BYTES;
    const report = (label) => onProgress?.({ label, received, total });
    const onBytes = (n) => {
      received += n;
      report("Loading games…");
    };
    report("Loading games…");
    const gameBytes = new Map(); // "<id>/<file>" → Uint8Array
    for (const g of GAMES) {
      for (const f of g.files) {
        gameBytes.set(
          g.id + "/" + f,
          await fetchFile(VENDOR_BASE + "games/" + g.id + "/" + f, onBytes),
        );
      }
    }
    const dataBytes = [];
    for (const [f] of DATA_FILES) {
      dataBytes.push(await fetchFile(VENDOR_BASE + "data/" + f, onBytes));
    }
    // User-supplied game data from the VFS, read up front so preRun
    // can write it synchronously. Failures (e.g. storage trouble)
    // must not block the bundled games.
    const userFiles = await readVfsTree(USER_GAMES_DIR, { ensure: true }).catch((e) => {
      console.warn("[scummvm] /Home/Games import failed:", e);
      return [];
    });
    report("Starting…");

    let ready;
    const readyPromise = new Promise((resolve, reject) => {
      ready = { resolve, reject };
      setTimeout(() => reject(new Error("scummvm: wasm runtime never initialized")), 60_000);
    });

    const Module = {
      canvas,
      // The upstream pre-js overwrites Module.arguments from
      // location.hash; we bypass it entirely via callMain below.
      noInitialRun: true,
      locateFile: (path, prefix) => {
        if (path === "scummvm.wasm") return VENDOR_BASE + path;
        return prefix + path;
      },
      preRun: () => {
        const FS = Module.FS;
        FS.mkdir("/games");
        for (const g of GAMES) {
          FS.mkdir("/games/" + g.id);
          for (const f of g.files) {
            FS.createDataFile("/games/" + g.id, f, gameBytes.get(g.id + "/" + f), true, false);
          }
        }
        // ScummVM looks for themes + engine support data at DATA_PATH
        // (compiled in as /data).
        FS.mkdir("/data");
        DATA_FILES.forEach(([name], i) => {
          FS.createDataFile("/data", name, dataBytes[i], true, false);
        });
        // /Home/Games → /vfs (read-only import; nothing syncs back).
        // "Add Game…" browses the wasm FS, so this is what makes user
        // files visible to the launcher.
        writeTree(FS, "/vfs", userFiles);
        // Persistent saves + config: IDBFS mounted at /saves, restored
        // before main runs. addRunDependency holds the runtime until
        // the restore completes; the first-run ini seed has to happen
        // inside the callback (after restore) so an existing ini wins.
        FS.mkdir("/saves");
        FS.mount(FS.filesystems.IDBFS, {}, "/saves");
        Module.addRunDependency("scummvm-idbfs");
        FS.syncfs(true, (err) => {
          if (err) console.warn("[scummvm] IDBFS restore failed:", err);
          if (!FS.analyzePath("/saves/scummvm.ini").exists) {
            FS.writeFile("/saves/scummvm.ini", defaultIni());
          } else {
            // Heal a persisted fullscreen=true: at boot there's no user
            // gesture, so the Fullscreen API can't engage and ScummVM
            // would size its window to the whole browser viewport —
            // cut off / broken in the fixed 640×480 stage. Fullscreen
            // is a per-session toggle here, not a persistent pref.
            const ini = FS.readFile("/saves/scummvm.ini", { encoding: "utf8" });
            const cleaned = ini.replace(/^fullscreen=true\n?/gm, "");
            if (cleaned !== ini) FS.writeFile("/saves/scummvm.ini", cleaned);
          }
          Module.removeRunDependency("scummvm-idbfs");
        });
      },
      onRuntimeInitialized: () => ready.resolve(),
      // ScummVM exiting on its own (GMM "Quit") unwinds through the
      // glue's quit_ — close the cb-window so the app doesn't sit
      // around as a frozen canvas. Rethrow so the glue still unwinds
      // its main loop; the registry quit path runs shutdownEngine.
      quit: (_status, toThrow) => {
        if (engineHandle) {
          setTimeout(async () => {
            const { quitApp } = await import("../../app-registry.js");
            quitApp("scummvm");
          }, 0);
        }
        throw toThrow;
      },
      print: (text) => console.log("[scummvm]", text),
      printErr: (text) => console.warn("[scummvm]", text),
      setStatus: () => {},
      monitorRunDependencies: () => {},
    };

    window.Module = Module;
    installCanvasIdShim(canvas);
    await loadClassicScript(SCRIPT_URL);
    // Shadow-DOM fixes (specialHTMLTargets registration + transform-free
    // getBoundingClientRect) — shared adapter, see js/wasm-canvas.js.
    // Must run after the glue script (specialHTMLTargets exists then).
    adaptShadowCanvas(canvas);
    // Route SDL_SetWindowTitle to the cb-window titlebar instead of the
    // browser tab (see routeWindowTitle in js/wasm-canvas.js).
    routeWindowTitle(canvas, { format: (t) => t || "ScummVM" });
    await readyPromise;

    // No game target → ScummVM's launcher GUI, with the three bundled
    // games registered via the seeded ini.
    Module.callMain(["--savepath=/saves", "--config=/saves/scummvm.ini"]);

    saveSyncTimer = window.setInterval(() => {
      if (engineHandle) syncSaves(Module, null);
    }, 15_000);

    engineHandle = {
      module: Module,
      canvas,
      destroy() {
        if (window.Module === Module) delete window.Module;
        engineHandle = null;
      },
    };

    // Canvas needs focus for SDL2's key handling; re-grab focus on any
    // pointer activity inside the cb-window (clicks on chrome steal it).
    canvas.focus();
    installCanvasRefocus(canvas, { isLive: () => !!engineHandle });

    return engineHandle;
  })();

  try {
    return await bootPromise;
  } catch (e) {
    bootPromise = null;
    throw e;
  }
}

// Classic (non-module) emscripten glue: inject a <script> tag and wait.
function loadClassicScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = () => resolve(undefined);
    s.onerror = () => reject(new Error("failed to load " + url));
    document.body.appendChild(s);
    loadedScript = s;
  });
}
