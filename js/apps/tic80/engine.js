// TIC-80 engine wrapper — loads vendor/tic80/tic80.js (the official
// prebuilt Emscripten browser build) and binds it to the cb-window's
// <canvas>. Classic-script glue like DOOM's: we pre-populate
// window.Module, inject a <script> tag, and patch the glue's globals
// synchronously after script eval (the wasm fetch hasn't resolved yet,
// so patches land before the runtime starts).
//
// Persistence: the wasm mounts IDBFS at a directory chosen by C code
// (its XDG data dir) and calls FS.syncfs(true) once to hydrate it, then
// FS.syncfs(false) after every save. The glue predates/omits
// FS.trackingDelegate, so the VFS mirror can't be event-driven like
// DOSBox's — instead we wrap FS.syncfs:
//   - the first populate=true completion = "persist dir is hydrated" →
//     index.js seeds /Home/TIC-80 content in and installs the mirror;
//   - every populate=false completion = "TIC-80 saved something" → we
//     snapshot the persist dir, diff against the previous snapshot
//     (fs-snapshot.js), and report the changes outbound.
// IDBFS stays as TIC-80's native cache; the VFS copy is the user-visible
// truth (re-seeded into the FS on every boot).

import { diffSnapshots, snapshotTree } from "./fs-snapshot.js";
import {
  adaptShadowCanvas,
  routeWindowTitle,
  dropEngineEventListeners,
} from "../../wasm-canvas.js";
import { releaseSlot } from "../../emscripten-slot.js";

const SCRIPT_URL = "vendor/tic80/tic80.js";

// TIC-80's full frame (240×136 screen + built-in border) — the aspect
// every canvas size must be a multiple of.
const FRAME_W = 256;
const FRAME_H = 144;

// Top-level entries in TIC-80's persist dir that are engine-owned, not
// user carts — never mirrored to /Home/TIC-80. `.tic.cfg` etc. would be
// caught by the dot rule; keep the explicit names for the known ones.
const EXCLUDE_TOP = new Set([".local", ".tic80config"]);
const isHidden = (name) => name.startsWith(".");

let instance = null; // { module, canvas, persistDir, … } once booted
let bootPromise = null; // in-flight boot, dedup'd across callers
let loadedScript = null; // injected <script> tag; nullable after teardown

export function getInstance() {
  return instance;
}

// Walk the persist dir into a rel→bytes snapshot (excluding hidden /
// engine-owned top-level entries).
function takeSnapshot(FS, persistDir) {
  const reader = {
    list(rel) {
      const abs = rel ? persistDir + "/" + rel : persistDir;
      let names = [];
      try {
        names = FS.readdir(abs);
      } catch {
        return [];
      }
      const out = [];
      for (const name of names) {
        if (name === "." || name === "..") continue;
        if (!rel && isHidden(name)) continue;
        let st;
        try {
          st = FS.stat(abs + "/" + name);
        } catch {
          continue;
        }
        out.push({ name, dir: FS.isDir(st.mode) });
      }
      return out;
    },
    read(rel) {
      try {
        return FS.readFile(persistDir + "/" + rel);
      } catch {
        return null;
      }
    },
  };
  return snapshotTree(reader, { exclude: EXCLUDE_TOP });
}

function fsMkdirp(FS, abs) {
  let cur = "";
  for (const seg of String(abs).split("/")) {
    if (!seg) continue;
    cur += "/" + seg;
    try {
      FS.mkdir(cur);
    } catch {
      /* exists */
    }
  }
}

function rmrf(FS, abs) {
  let st;
  try {
    st = FS.stat(abs);
  } catch {
    return; // already gone
  }
  if (FS.isDir(st.mode)) {
    for (const name of FS.readdir(abs)) {
      if (name === "." || name === "..") continue;
      rmrf(FS, abs + "/" + name);
    }
    FS.rmdir(abs);
  } else {
    FS.unlink(abs);
  }
}

// MirrorBridge (js/wasm-fs createVfsMirror's delegate) rooted at the
// persist dir. Inbound mutations also update the engine's snapshot so
// the next syncfs diff doesn't echo VFS-originated writes back out.
function makeBridge(inst) {
  const abs = (rel) => inst.persistDir + "/" + rel;
  return {
    readFile(rel) {
      if (!rel) return null;
      try {
        return inst.FS.readFile(abs(rel));
      } catch {
        return null;
      }
    },
    writeFile(rel, bytes) {
      if (!rel) return;
      try {
        const dir = abs(rel).split("/").slice(0, -1).join("/");
        fsMkdirp(inst.FS, dir);
        inst.FS.writeFile(abs(rel), bytes);
        inst.snapshot.set(rel, bytes);
      } catch (e) {
        console.warn("[tic80] inbound write:", rel, e);
      }
    },
    mkdir(rel) {
      if (!rel) return;
      try {
        fsMkdirp(inst.FS, abs(rel));
      } catch (e) {
        console.warn("[tic80] inbound mkdir:", rel, e);
      }
    },
    removePath(rel) {
      if (!rel) return;
      try {
        rmrf(inst.FS, abs(rel));
        for (const key of inst.snapshot.keys()) {
          if (key === rel || key.startsWith(rel + "/")) inst.snapshot.delete(key);
        }
      } catch (e) {
        console.warn("[tic80] inbound remove:", rel, e);
      }
    },
    dirExists(rel) {
      try {
        inst.FS.stat(abs(rel));
        return true;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Boot TIC-80 onto `canvas`. Dedup'd: concurrent callers share one boot.
 * @param {{
 *   canvas?: HTMLCanvasElement,
 *   onPersistReady?: (inst: any) => void | Promise<void>,
 *   onChanges?: (changes: { kind: "write" | "delete", path: string }[]) => void,
 * }} [opts]
 *   onPersistReady — IDBFS is hydrated; persist dir + bridge are known.
 *     Seed VFS content via `inst.bridge` here, then `inst.resetSnapshot()`.
 *   onChanges — TIC-80 saved something (post-save syncfs); diffed changes.
 */
export async function bootEngine({ canvas, onPersistReady = null, onChanges = null } = {}) {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");

  bootPromise = (async () => {
    let ready;
    const readyPromise = new Promise((resolve, reject) => {
      ready = { resolve, reject };
      setTimeout(() => reject(new Error("tic80: wasm runtime never initialized")), 30_000);
    });

    let consoleReadyResolve;
    /** @type {Promise<void>} */
    const consoleReady = new Promise((r) => {
      consoleReadyResolve = r;
    });

    const Module = {
      canvas,
      arguments: [],
      // The glue resolves tic80.wasm against its own script URL, but our
      // cache-busting query string makes that brittle — pin it.
      locateFile: (path, prefix) =>
        path === "tic80.wasm" ? "vendor/tic80/tic80.wasm" : prefix + path,
      onRuntimeInitialized: () => ready.resolve(),
      // The stock glue's add-file popup does document.getElementById on
      // light-DOM ids that don't exist here (and files arrive through
      // the /Home/TIC-80 mirror anyway) — answer "cancelled".
      showAddPopup: (callback) => callback(null, null),
      // The console greets with "hello! type help for help" once it's
      // interactive — the only observable "ready for typed commands"
      // signal (runtime init + persist mount both happen earlier,
      // while keystrokes still fall into the void).
      print: (text) => {
        console.log("[tic80]", text);
        if (String(text).includes("type help")) consoleReadyResolve();
      },
      printErr: (text) => console.warn("[tic80]", text),
      setStatus: () => {},
      monitorRunDependencies: () => {},
    };
    window.Module = Module;

    await loadClassicScript(SCRIPT_URL);

    const g = /** @type {any} */ (window);
    // Shared SDL/shadow-DOM adapter (js/wasm-canvas.js): registers the
    // canvas in specialHTMLTargets (emscripten's querySelector can't
    // pierce the shadow root) AND shims getBoundingClientRect to report
    // the transform-free layout size — cb-windows carry a .fade-in
    // scale(0.98)/settling transform, and SDL re-adopting those scaled
    // fractional rects on every resize event is what made the frame
    // spiral smaller on drag-resize.
    adaptShadowCanvas(canvas);
    // Route SDL_SetWindowTitle to the cb-window titlebar, not the
    // browser tab (see routeWindowTitle in js/wasm-canvas.js).
    routeWindowTitle(canvas, { format: (t) => t || "TIC-80" });
    if (g.specialHTMLTargets) {
      // Extra aliases beyond the adapter's "#canvas": the glue's
      // getCanvasElementSize round-trips through the BARE element id
      // (`target.id`, no "#"), which would otherwise fall through to
      // querySelector("tic80-canvas") — a tag selector matching nothing.
      g.specialHTMLTargets["#tic80-canvas"] = canvas;
      g.specialHTMLTargets["tic80-canvas"] = canvas;
      g.specialHTMLTargets["canvas"] = canvas;
    }

    // tic80.js is a classic top-level script, so its `var FS` lands on
    // window — patch the FS *object* (shared with the glue's closure
    // references) before the wasm runs.
    const FS = g.FS;
    if (!FS) throw new Error("tic80: FS global missing after glue load");

    let persistReadyResolve;
    const inst = {
      module: Module,
      canvas,
      FS,
      persistDir: null, // captured from the IDBFS mount
      bridge: null,
      resizeObserver: /** @type {ResizeObserver | null} */ (null),
      snapshot: new Map(),
      // Resolves once IDBFS is hydrated and the VFS seed has run —
      // the earliest moment console commands can see user carts.
      persistReady: /** @type {Promise<void>} */ (
        new Promise((r) => {
          persistReadyResolve = r;
        })
      ),
      // Resolves when the console prompt accepts typed input.
      consoleReady,
      resetSnapshot() {
        this.snapshot = takeSnapshot(FS, this.persistDir);
      },
    };

    // The runtime's only FS.mount call is the IDBFS persist dir —
    // capture wherever upstream points it instead of hardcoding the
    // XDG path.
    const origMount = FS.mount.bind(FS);
    FS.mount = (type, opts, dir) => {
      if (dir && dir !== "/" && !inst.persistDir) {
        inst.persistDir = String(dir).replace(/\/+$/, "");
        inst.bridge = makeBridge(inst);
      }
      return origMount(type, opts, dir);
    };

    // syncfs(true) hydrates from IDB (once, at startup); syncfs(false)
    // persists after each save. Hook both completions.
    let persistAnnounced = false;
    const origSyncfs = FS.syncfs.bind(FS);
    FS.syncfs = (populate, callback) => {
      if (typeof populate === "function") {
        callback = populate;
        populate = false;
      }
      return origSyncfs(populate, (err) => {
        try {
          callback?.(err);
        } catch (e) {
          // emscripten longjmps out of main with a literal "unwind"
          // throw when the main loop starts; via this async callback
          // nothing upstream catches it, so swallow it here exactly
          // like emscripten's own callMain does (anything else would
          // hit the global error handler → BSOD).
          if (e !== "unwind") throw e;
        } finally {
          if (err) {
            console.warn("[tic80] syncfs:", err);
          } else if (populate && !persistAnnounced && inst.persistDir) {
            persistAnnounced = true;
            Promise.resolve(onPersistReady?.(inst))
              .catch((e) => console.warn("[tic80] persist seed failed:", e))
              .finally(persistReadyResolve);
          } else if (!populate && inst.persistDir && onChanges) {
            const next = takeSnapshot(FS, inst.persistDir);
            const changes = diffSnapshots(inst.snapshot, next);
            inst.snapshot = next;
            if (changes.length) onChanges(changes);
          }
        }
      });
    };

    await readyPromise;

    // Sizing contract: the CANVAS is always exactly 16:9 (TIC-80's full
    // 256×144 frame) — JS aspect-fits its CSS box inside the stage and
    // the stage letterboxes (flex-centered, border-colored background).
    //
    // SDL learns the canvas size EXACTLY ONCE: a synthetic `resize`
    // after the console is up (its SDL window starts at 256×144×uiScale
    // and only re-reads the canvas on browser resize events, which
    // never fire naturally for a desktop window). This particular
    // prebuilt glue (emscripten 2023) wedges its renderer at a small
    // stale size on ANY post-boot resize when devicePixelRatio > 1 —
    // unrecoverably, even with adaptShadowCanvas's transform-free
    // rects, settled single resizes, same-size re-nudges, and two-step
    // resizes (all tried; ScummVM's newer SDL build doesn't have this
    // bug, see .claude/rules/sdl-emscripten.md's external-sizing notes).
    // So the backing stays at its boot resolution and window
    // resize/maximize rescales only the CSS box — nearest-neighbor
    // upscale on chunky pixels, and SDL's mouse handling already
    // scales by the CSS rect.
    const stage = canvas.parentElement;
    const fitBox = () => {
      if (!stage || !canvas.isConnected) return;
      const s = Math.min(stage.clientWidth / FRAME_W, stage.clientHeight / FRAME_H);
      if (s <= 0) return;
      // `important` so SDL's own inline style writes can't win.
      canvas.style.setProperty("width", Math.round(FRAME_W * s) + "px", "important");
      canvas.style.setProperty("height", Math.round(FRAME_H * s) + "px", "important");
    };
    consoleReady.then(() => {
      fitBox();
      window.dispatchEvent(new Event("resize")); // the one and only SDL sync
    });
    const ro = new ResizeObserver(fitBox);
    if (stage) ro.observe(stage);
    inst.resizeObserver = ro;

    instance = inst;
    return inst;
  })().catch((err) => {
    bootPromise = null; // allow retry after a failed boot
    throw err;
  });

  return bootPromise;
}

// Fully tear down the wasm so a later bootEngine() starts fresh.
// Same shape as DOOM's shutdown (see js/apps/doom/engine.js):
//   1. pause the main loop, 2. close SDL's AudioContext, 3. clone the
//   canvas to drop SDL listeners, 4. remove the script tag, 5. drop
//   window.Module (re-eval of the glue reassigns its other globals).
export function shutdownEngine() {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;
  const m = inst.module;

  try {
    inst.resizeObserver?.disconnect();
  } catch {}

  try {
    /** @type {any} */ (m).pauseMainLoop?.();
  } catch (e) {
    console.warn("[tic80] pauseMainLoop:", e);
  }

  const ac = /** @type {any} */ (m)?.SDL2?.audioContext || /** @type {any} */ (m)?.audioContext;
  if (ac) {
    try {
      ac.close();
    } catch {}
  }

  if (inst.canvas?.parentNode) {
    const clone = inst.canvas.cloneNode(false);
    inst.canvas.parentNode.replaceChild(clone, inst.canvas);
  }

  if (loadedScript?.parentNode) loadedScript.parentNode.removeChild(loadedScript);
  loadedScript = null;

  if (window.Module === m) {
    // Drop the leaked window/document SDL listeners before another engine
    // reuses these globals (see js/wasm-canvas.js).
    dropEngineEventListeners();
    // Gate the glue's callUserCallback so stale Browser.safeSetTimeout
    // timers firing after teardown no-op instead of throwing
    // "Module is not defined" (see .claude/rules — classic-script
    // globals are shared; only touch them while they're still ours).
    /** @type {any} */ (window).ABORT = true;
    try {
      delete window.Module;
    } catch {
      window.Module = undefined;
    }
  }

  // The glue declares `var calledRun;` (no initializer) at top level.
  // Re-evaluating the script does NOT reset an already-defined var
  // global, and var globals can't be `delete`d — so after one boot the
  // stale `true` makes the next eval's doRun() bail before initRuntime
  // and the relaunch hangs forever on a black screen. Reset by
  // assignment. (Globals declared WITH initializers reassign on
  // re-eval and don't need this.)
  /** @type {any} */ (window).calledRun = undefined;

  releaseSlot("tic80");
}

// Type a console command into the runtime by synthesizing keyboard
// events on the canvas (SDL2's emscripten backend doesn't check
// isTrusted). Used by openFile to `load`/`run` a cart that was just
// written into the persist dir.
//
// Two non-obvious requirements, both verified empirically:
//  - `composed: true` — constructed KeyboardEvents default to
//    composed:false and never escape the canvas's shadow root, so the
//    glue's window-level listeners would miss them.
//  - keys must be HELD across frames: TIC-80 keeps a held-key state
//    array (down on keydown, up on keyup) that its main loop samples
//    once per frame, so a keydown+keyup in the same task is invisible.
//    Characters echo through the keypress/TEXTINPUT path immediately,
//    but Enter is keydown-state only — hold each key a couple frames.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function typeCommand(text) {
  const send = (type, init) =>
    instance?.canvas?.dispatchEvent(
      new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }),
    );
  for (const ch of text) {
    if (!instance) return; // torn down mid-type
    if (ch === "\n") {
      const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13 };
      send("keydown", enter);
      await sleep(50); // ≥2 frames at 60fps so the held state is sampled
      send("keyup", enter);
      await sleep(34);
      continue;
    }
    // Printable characters need BOTH halves: a keydown with a VALID
    // `code` (SDL only activates its text-input path off a mappable
    // scancode — and a wrong guess maps to a random key; an unmapped
    // underscore once resolved to a line-clearing key and ate the
    // whole command), plus a keypress whose charCode carries the text.
    const k = KEY_INIT[ch.toLowerCase()];
    if (!k) {
      console.warn("[tic80] typeCommand: unmapped char", JSON.stringify(ch));
      continue;
    }
    const cc = ch.charCodeAt(0);
    send("keydown", { key: ch, ...k });
    send("keypress", { key: ch, code: k.code, charCode: cc, keyCode: cc, which: cc });
    send("keyup", { key: ch, ...k });
    await sleep(34);
  }
}

// Browser code/keyCode pairs for the characters console commands use
// (cart names are sanitized to [a-z0-9_-] by index.js's ticName).
const KEY_INIT = (() => {
  /** @type {Record<string, { code: string, keyCode: number, shiftKey?: boolean }>} */
  const m = {};
  for (let i = 0; i < 26; i++) {
    const c = String.fromCharCode(97 + i);
    m[c] = { code: "Key" + c.toUpperCase(), keyCode: 65 + i };
  }
  for (let d = 0; d <= 9; d++) m[String(d)] = { code: "Digit" + d, keyCode: 48 + d };
  m[" "] = { code: "Space", keyCode: 32 };
  m["."] = { code: "Period", keyCode: 190 };
  m["-"] = { code: "Minus", keyCode: 189 };
  m["_"] = { code: "Minus", keyCode: 189, shiftKey: true };
  return m;
})();

function loadClassicScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    // Bust the per-session cache so a relaunch after shutdown actually
    // re-evaluates the glue with a fresh closure.
    s.src = url + "?t=" + Date.now();
    s.async = true;
    s.onload = () => resolve(undefined);
    s.onerror = () => reject(new Error("tic80: script load failed (" + url + ")"));
    document.head.appendChild(s);
    loadedScript = s;
  });
}
