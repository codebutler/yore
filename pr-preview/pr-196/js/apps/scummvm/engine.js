// ScummVM engine wrapper — loads vendor/scummvm/scummvm.js (emscripten
// glue + wasm + preloaded data) and binds it to the cb-window's
// <canvas>. Modeled on js/apps/doom/engine.js; differences:
//
//  - Game data is fetched per-launch (the selected game only) and
//    written into MEMFS in preRun, then ScummVM autodetects + runs it.
//  - Saves persist: /saves is an IDBFS mount (the vendored build links
//    -lidbfs.js). We restore it before main runs and flush it on a
//    timer + at shutdown. scummvm.ini lives there too, so in-game
//    option tweaks survive reloads.
//  - The upstream --pre-js resets Module.arguments from location.hash,
//    so we boot with noInitialRun and call Module.callMain(args)
//    ourselves (callMain is in EXPORTED_RUNTIME_METHODS).

import { gameById } from "./games.js";

const VENDOR_BASE = "vendor/scummvm/";
const SCRIPT_URL = VENDOR_BASE + "scummvm.js";

// Support files ScummVM expects at DATA_PATH (/data), trimmed to what
// the three bundled engines + the classic GUI theme actually need.
// Sizes are baked in for launch-progress accuracy (build.sh keeps them
// in sync — they're only used for the progress denominator).
const DATA_FILES = [
  ["scummclassic.zip", 15872],
  ["scummmodern.zip", 64149],
  ["helpdialog.zip", 207764],
  ["sky.cpt", 419427], // Beneath a Steel Sky control data
  ["queen.tbl", 1100505], // FOTAQ resource table
  ["lure.dat", 769120], // Lure of the Temptress engine data
];
const DATA_BYTES = DATA_FILES.reduce((n, [, b]) => n + Number(b), 0);

let engineHandle = null; // resolved after first bootEngine()
let bootPromise = null; // in-flight boot, dedup'd across callers
let loadedScript = null; // injected <script>; nullable after teardown
let saveSyncTimer = 0; // periodic IDBFS flush
let syncInFlight = false;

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

// Fully tear down the wasm so a subsequent bootEngine() starts fresh
// (game picker re-shows). Same steps as DOOM's shutdownEngine, plus a
// final save flush before the FS goes away.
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
  // listeners; window-side ones leak but reference an Instance that's
  // about to be unreachable.
  if (engineHandle.canvas?.parentNode) {
    const clone = engineHandle.canvas.cloneNode(false);
    engineHandle.canvas.parentNode.replaceChild(clone, engineHandle.canvas);
  }

  if (loadedScript?.parentNode) loadedScript.parentNode.removeChild(loadedScript);
  loadedScript = null;

  if (window.Module === m) {
    try {
      delete window.Module;
    } catch {
      window.Module = undefined;
    }
  }
  engineHandle = null;
  bootPromise = null;
}

// Fetch one game file with byte-granular progress.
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

export async function bootEngine({ canvas = null, gameId = null, onProgress = null } = {}) {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const game = gameById(gameId);
  if (!game) throw new Error("bootEngine: unknown game " + gameId);

  bootPromise = (async () => {
    // Fetch the game's data files + ScummVM's /data support set up
    // front so preRun can write them synchronously into MEMFS.
    let received = 0;
    const total = game.bytes + DATA_BYTES;
    const report = (label) => onProgress?.({ label, received, total });
    const onBytes = (n) => {
      received += n;
      report("Loading " + game.label + "…");
    };
    report("Loading " + game.label + "…");
    const fileBytes = [];
    for (const f of game.files) {
      fileBytes.push(await fetchFile(VENDOR_BASE + "games/" + game.id + "/" + f, onBytes));
    }
    const dataBytes = [];
    for (const [f] of DATA_FILES) {
      dataBytes.push(await fetchFile(VENDOR_BASE + "data/" + f, onBytes));
    }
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
        FS.mkdir("/game");
        game.files.forEach((name, i) => {
          FS.createDataFile("/game", name, fileBytes[i], true, false);
        });
        // ScummVM looks for themes + engine support data at DATA_PATH
        // (compiled in as /data).
        FS.mkdir("/data");
        DATA_FILES.forEach(([name], i) => {
          FS.createDataFile("/data", name, dataBytes[i], true, false);
        });
        // Persistent saves + config: IDBFS mounted at /saves, restored
        // before main runs. addRunDependency holds the runtime until
        // the restore completes.
        FS.mkdir("/saves");
        FS.mount(FS.filesystems.IDBFS, {}, "/saves");
        Module.addRunDependency("scummvm-idbfs");
        FS.syncfs(true, (err) => {
          if (err) console.warn("[scummvm] IDBFS restore failed:", err);
          Module.removeRunDependency("scummvm-idbfs");
        });
      },
      onRuntimeInitialized: () => ready.resolve(),
      print: (text) => console.log("[scummvm]", text),
      printErr: (text) => console.warn("[scummvm]", text),
      setStatus: () => {},
      monitorRunDependencies: () => {},
    };

    window.Module = Module;
    await loadClassicScript(SCRIPT_URL);
    await readyPromise;

    // --auto-detect: detect + launch the game at -p without needing a
    // pre-seeded scummvm.ini. Config + saves both live on the IDBFS
    // mount so in-game settings persist too.
    // --aspect-ratio: 320×200 games render 640×480 (original 4:3 CRT
    // stretch) — must match the canvas attrs in template.html.
    // --gfx-mode=surfacesdl: the OpenGL graphics manager mis-sizes its
    // viewport against our shadow-DOM canvas (frame drawn shifted up
    // with a black band at the bottom); the software path sizes
    // correctly and 320×200 games don't need GL.
    Module.callMain([
      "--auto-detect",
      "--path=/game",
      "--savepath=/saves",
      "--config=/saves/scummvm.ini",
      "--aspect-ratio",
      "--gfx-mode=surfacesdl",
    ]);

    saveSyncTimer = window.setInterval(() => {
      if (engineHandle) syncSaves(Module, null);
    }, 15_000);

    engineHandle = {
      module: Module,
      canvas,
      gameId,
      destroy() {
        if (window.Module === Module) delete window.Module;
        engineHandle = null;
      },
    };

    // Canvas needs focus for SDL2's key handling; re-grab focus on any
    // pointer activity inside the cb-window (clicks on chrome steal it).
    canvas.focus();
    const canvasRoot = /** @type {any} */ (canvas.getRootNode());
    const win = (canvasRoot.host || canvas).closest("cb-window");
    if (win) {
      const refocus = () => {
        if (engineHandle?.canvas?.isConnected) {
          engineHandle.canvas.focus({ preventScroll: true });
        }
      };
      win.addEventListener("pointerdown", refocus);
    }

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
