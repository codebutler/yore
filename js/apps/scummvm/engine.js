// ScummVM engine host — runs the wasm OFF the main thread (issue #280).
//
// ScummVM's emscripten port is a single-threaded ASYNCIFY build. Rather than
// PROXY_TO_PTHREAD (which promotes its cooperative audio/timer callbacks into
// real pthreads that deadlock on mutexes the port treats as no-ops), we run the
// stock single-threaded build inside ONE dedicated Web Worker
// (js/apps/scummvm/scummvm-worker.js). The worker is the wasm's only thread, so
// it stays single-threaded (no deadlock) while moving off the browser main
// thread. This host:
//   - transfers an OffscreenCanvas to the worker (SDL renders into it; it
//     displays on the <canvas> here automatically),
//   - forwards keyboard/mouse to the worker (DOM events don't fire in a worker),
//   - plays the PCM the worker ships out on a real main-thread AudioContext
//     (a worker has no AudioContext),
//   - owns lifecycle: teardown terminates the worker; relaunch spawns a fresh
//     one (the wasm can't be re-instantiated in place).
//
// Saves persist via IDBFS *inside the worker* (IndexedDB works in workers); this
// host only asks the worker to flush on teardown. The bundled games + /data
// support set are listed in games.js / DATA_FILES and fetched by the worker.

import { GAMES } from "./games.js";
import { readVfsTree } from "../../wasm-fs/index.js";
import { releaseSlot } from "../../emscripten-slot.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";

const USER_GAMES_DIR = "/Home/Games";
const WORKER_URL = new URL("./scummvm-worker.js", import.meta.url);
// Repo-root base the worker fetches assets against (engine.js is 3 dirs deep).
const BASE = new URL("../../../", import.meta.url).href;

// Support files ScummVM expects at DATA_PATH (/data): GUI themes + the bundled
// engines' data. Kept in sync with vendor/scummvm/build.sh.
const DATA_FILES = [
  "scummclassic.zip",
  "scummmodern.zip",
  "scummremastered.zip",
  "helpdialog.zip",
  "gui-icons.dat",
  "sky.cpt",
  "queen.tbl",
  "lure.dat",
];

// First-run scummvm.ini registering the three bundled games (the worker only
// seeds this when /saves/scummvm.ini doesn't already exist).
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

let engineHandle = null; // resolved after bootEngine()
let bootPromise = null; // in-flight boot, dedup'd across callers

export function getEngine() {
  return engineHandle;
}

// resumeEngine kept as a no-op so index.js can import it unchanged.
export function resumeEngine() {}

export async function bootEngine({ canvas = null, onProgress = null } = {}) {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");

  bootPromise = (async () => {
    onProgress?.({ label: "Loading ScummVM…", received: 0, total: 1 });

    // User game data from the VFS, read on this thread (the worker has no VFS
    // access) and passed in for the worker to write into MEMFS at /vfs.
    const userFiles = await readVfsTree(USER_GAMES_DIR, { ensure: true }).catch((e) => {
      console.warn("[scummvm] /Home/Games import failed:", e);
      return [];
    });

    const offscreen = canvas.transferControlToOffscreen();
    const worker = new Worker(WORKER_URL);

    // ── main-thread audio: schedule the worker's PCM gaplessly ───────────────
    /** @type {AudioContext | null} */
    let audioCtx = null;
    let nextAudioTime = 0;
    const ensureAudio = () => {
      if (!audioCtx) {
        const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
        audioCtx = new Ctx();
      }
      return audioCtx;
    };
    /** @param {number} sampleRate @param {Float32Array[]} channels */
    const playPCM = (sampleRate, channels) => {
      const ctx = ensureAudio();
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++)
        buf.copyToChannel(/** @type {any} */ (channels[c]), c);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      const now = ctx.currentTime;
      if (nextAudioTime < now + 0.02) nextAudioTime = now + 0.06; // prime lookahead
      if (nextAudioTime > now + 0.5) return; // drop if we somehow ran far ahead
      src.start(nextAudioTime);
      nextAudioTime += frames / sampleRate;
    };

    // ── boot handshake ───────────────────────────────────────────────────────
    let bootResolve;
    const ready = new Promise((res, rej) => {
      bootResolve = res;
      setTimeout(() => rej(new Error("scummvm: worker never became ready")), 60_000);
    });
    worker.onmessage = (e) => {
      const m = e.data;
      switch (m.type) {
        case "ready":
          bootResolve();
          break;
        case "audio":
          playPCM(m.sampleRate, m.channels);
          break;
        case "title":
          if (engineHandle?.win) {
            try {
              engineHandle.win.setTitle?.(m.text || "ScummVM");
            } catch {}
          }
          break;
        case "exit":
          // ScummVM quit itself (GMM "Quit") — close the cb-window.
          setTimeout(async () => {
            const { quitApp } = await import("../../app-registry.js");
            quitApp("scummvm");
          }, 0);
          break;
        case "log":
          console.log("[scummvm]", m.text);
          break;
        case "err":
          console.warn("[scummvm]", m.text);
          break;
      }
    };
    worker.onerror = (e) => {
      console.warn("[scummvm worker]", e.message);
    };

    worker.postMessage(
      {
        type: "boot",
        canvas: offscreen,
        base: BASE,
        args: ["--savepath=/saves", "--config=/saves/scummvm.ini"],
        games: GAMES.map((g) => ({ id: g.id, files: g.files })),
        dataFiles: DATA_FILES,
        userFiles,
        defaultIni: defaultIni(),
      },
      [offscreen],
    );

    // ── input forwarding: DOM events here → injected into SDL in the worker ──
    const cleanups = [];
    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (ev) => {
      const r = canvas.getBoundingClientRect();
      return { fx: (ev.clientX - r.left) / r.width, fy: (ev.clientY - r.top) / r.height };
    };
    const sendMouse = (kind, ev, button) => {
      const { fx, fy } = frac(ev);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        ctrl: ev.ctrlKey,
        shift: ev.shiftKey,
        alt: ev.altKey,
        meta: ev.metaKey,
      });
    };
    const onMove = (ev) => sendMouse("mousemove", ev);
    const onDown = (ev) => {
      canvas.focus?.();
      if (ev.button < 3) buttons[ev.button] = true;
      sendMouse("mousedown", ev, ev.button);
    };
    const onUp = (ev) => {
      if (ev.button < 3) buttons[ev.button] = false;
      sendMouse("mouseup", ev, ev.button);
    };
    const onWheel = (ev) => {
      ev.preventDefault();
      const { fx, fy } = frac(ev);
      worker.postMessage({ type: "input", ev: "mouse", kind: "wheel", fx, fy, deltaY: ev.deltaY });
    };
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    cleanups.push(() => {
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      canvas.removeEventListener("wheel", onWheel);
    });

    // Keyboard: only while the ScummVM canvas holds focus inside its shadow root
    // (so we don't swallow keys meant for other windows). Forward keydown/keyup.
    const canvasRoot = /** @type {any} */ (canvas.getRootNode());
    const hasFocus = () => canvas.isConnected && canvasRoot.activeElement === canvas;
    const sendKey = (kind, ev) => {
      if (!hasFocus()) return;
      ev.preventDefault();
      worker.postMessage({
        type: "input",
        ev: "key",
        kind,
        key: ev.key,
        code: ev.code,
        keyCode: ev.keyCode,
        charCode: ev.charCode,
        location: ev.location,
        repeat: ev.repeat,
        ctrl: ev.ctrlKey,
        shift: ev.shiftKey,
        alt: ev.altKey,
        meta: ev.metaKey,
      });
    };
    const onKeyDown = (ev) => sendKey("keydown", ev);
    const onKeyUp = (ev) => sendKey("keyup", ev);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    cleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    });

    await ready;
    onProgress?.({ label: "Ready", received: 1, total: 1 });

    const win = /** @type {any} */ (canvasRoot.host || canvas).closest?.(WINDOW_SEL) || null;
    engineHandle = {
      worker,
      canvas,
      win,
      getAudioContext: () => audioCtx,
      _cleanups: cleanups,
      _closeAudio: () => {
        try {
          audioCtx?.close();
        } catch {}
        audioCtx = null;
      },
      destroy() {
        shutdownEngine();
      },
    };

    // Focus the canvas so keyboard routes here; refocus on pointer activity.
    canvas.focus?.({ preventScroll: true });
    if (win) {
      const refocus = () => {
        if (canvas.isConnected && canvasRoot.activeElement !== canvas)
          canvas.focus?.({ preventScroll: true });
      };
      win.addEventListener("pointerdown", refocus, true);
      cleanups.push(() => win.removeEventListener("pointerdown", refocus, true));
    }
    return engineHandle;
  })().catch((err) => {
    bootPromise = null;
    throw err;
  });

  return bootPromise;
}

export function shutdownEngine() {
  if (!engineHandle) return;
  const h = engineHandle;
  engineHandle = null;
  bootPromise = null;

  for (const fn of h._cleanups || []) {
    try {
      fn();
    } catch {}
  }
  // Ask the worker to flush saves, then terminate. Don't wait long — IndexedDB
  // transactions survive worker.terminate().
  try {
    h.worker.postMessage({ type: "quit" });
  } catch {}
  setTimeout(() => {
    try {
      h.worker.terminate();
    } catch {}
  }, 300);
  h._closeAudio?.();
  releaseSlot("scummvm");
}
