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
//
// DOM-typed driver (js/apps/scummvm/engine.ts): checked with the real `dom`
// lib by tsconfig.drivers.json (whose `files` list also exempts it from the
// no-DOM gate), zero `any` — see .claude/rules/gui-apps.md's ".hostEl() host
// + driver" seam. scummvm-window.ts imports this module's real exported types
// instead of casting `as unknown as` a local interface.

import { GAMES } from "./games.ts";
import { ensureVfsDir } from "../../wasm-fs/index.ts";
import { releaseSlot } from "../../emscripten-slot.ts";
import { WINDOW_SEL } from "../../window-manager/window-el.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import * as vfs from "../../vfs/index.ts";

const USER_GAMES_DIR = "/Home/Games";
const WORKER_URL = new URL("./scummvm-worker.ts", import.meta.url);
// Repo-root base the worker fetches assets against (engine.ts is 3 dirs deep).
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
function defaultIni(): string {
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

type OnProgress = (info: { label: string; received: number; total: number }) => void;

interface EngineHandle {
  worker: Worker;
  canvas: HTMLCanvasElement;
  win: HTMLElement | null;
  getAudioContext(): AudioContext | null;
  _cleanups: (() => void)[];
  _closeAudio(): void;
  destroy(): void;
}

let engineHandle: EngineHandle | null = null; // resolved after bootEngine()
let bootPromise: Promise<EngineHandle> | null = null; // in-flight boot, dedup'd across callers

export function getEngine(): EngineHandle | null {
  return engineHandle;
}

// resumeEngine kept as a no-op so index.js can import it unchanged.
export function resumeEngine(): void {}

export interface BootEngineOptions {
  canvas?: HTMLCanvasElement | null;
  onProgress?: OnProgress | null;
}

export async function bootEngine({
  canvas = null,
  onProgress = null,
}: BootEngineOptions = {}): Promise<EngineHandle> {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const bootCanvas = canvas;

  bootPromise = (async () => {
    onProgress?.({ label: "Loading ScummVM…", received: 0, total: 1 });

    // Ensure the user games folder exists; the worker mounts it live at /vfs via
    // VFSFS (no bulk copy — see the servicer below).
    await ensureVfsDir(USER_GAMES_DIR).catch((e: unknown) =>
      console.warn("[scummvm] /Home/Games ensure failed:", e),
    );

    const offscreen = bootCanvas.transferControlToOffscreen();
    const worker = new Worker(WORKER_URL);

    // ── VFS servicer: the worker's /vfs VFSFS client blocks on Atomics.wait
    //    over this SAB; we service each request against the async VFS
    //    (/Home/Games) and notify the worker. Saves stay on IDBFS (untouched). ──
    const sab = createSab();
    const backing = vfsSyncBacking(vfs, USER_GAMES_DIR);
    const servicer = createServicer(sab, backing);

    // ── main-thread audio: schedule the worker's PCM gaplessly ───────────────
    let audioCtx: AudioContext | null = null;
    let nextAudioTime = 0;
    const ensureAudio = (): AudioContext => {
      if (!audioCtx) {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new Ctx();
      }
      return audioCtx;
    };
    const playPCM = (sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void => {
      const ctx = ensureAudio();
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = ctx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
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
    let bootResolve!: () => void;
    const ready = new Promise<void>((res, rej) => {
      bootResolve = res;
      setTimeout(() => rej(new Error("scummvm: worker never became ready")), 60_000);
    });
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        sampleRate?: number;
        channels?: Float32Array<ArrayBuffer>[];
        text?: string;
      };
      switch (m.type) {
        case "go":
          // The worker's /vfs client is parked on Atomics.wait — service the
          // pending FS request against the async VFS and notify it back.
          void servicer.service();
          break;
        case "ready":
          bootResolve();
          break;
        case "audio":
          if (m.sampleRate != null && m.channels) playPCM(m.sampleRate, m.channels);
          break;
        case "title":
          if (engineHandle?.win) {
            try {
              engineHandle.win.setTitle?.(m.text || "ScummVM");
            } catch {
              /* ignore */
            }
          }
          break;
        case "exit":
          // ScummVM quit itself (GMM "Quit") — close the yore-window.
          setTimeout(async () => {
            const { quitApp } = await import("../../app-registry.ts");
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
    worker.onerror = (e: ErrorEvent) => {
      console.warn("[scummvm worker]", e.message);
    };

    worker.postMessage(
      {
        type: "boot",
        canvas: offscreen,
        base: BASE,
        sab, // SHARED (not transferred); the OffscreenCanvas is transferred
        args: ["--savepath=/saves", "--config=/saves/scummvm.ini"],
        games: GAMES.map((g) => ({ id: g.id, files: g.files })),
        dataFiles: DATA_FILES,
        defaultIni: defaultIni(),
      },
      [offscreen],
    );

    // ── input forwarding: DOM events here → injected into SDL in the worker ──
    const cleanups: (() => void)[] = [];
    // Evict the servicer's read-cache when /Home/Games changes under us (a game
    // added/removed in Filer while playing), so the guest never reads stale data.
    cleanups.push(
      vfs.subscribe(USER_GAMES_DIR, (e) => {
        if (e.path) backing.invalidatePath(e.path);
      }),
    );
    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (ev: MouseEvent) => {
      const r = bootCanvas.getBoundingClientRect();
      return { fx: (ev.clientX - r.left) / r.width, fy: (ev.clientY - r.top) / r.height };
    };
    const sendMouse = (kind: string, ev: MouseEvent, button?: number) => {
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
    const onMove = (ev: MouseEvent) => sendMouse("mousemove", ev);
    const onDown = (ev: MouseEvent) => {
      bootCanvas.focus?.();
      if (ev.button < 3) buttons[ev.button] = true;
      sendMouse("mousedown", ev, ev.button);
    };
    const onUp = (ev: MouseEvent) => {
      if (ev.button < 3) buttons[ev.button] = false;
      sendMouse("mouseup", ev, ev.button);
    };
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const { fx, fy } = frac(ev);
      worker.postMessage({ type: "input", ev: "mouse", kind: "wheel", fx, fy, deltaY: ev.deltaY });
    };
    bootCanvas.addEventListener("mousemove", onMove);
    bootCanvas.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    bootCanvas.addEventListener("wheel", onWheel, { passive: false });
    bootCanvas.addEventListener("contextmenu", (e) => e.preventDefault());
    cleanups.push(() => {
      bootCanvas.removeEventListener("mousemove", onMove);
      bootCanvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      bootCanvas.removeEventListener("wheel", onWheel);
    });

    // Keyboard: only while the ScummVM canvas holds focus inside its shadow root
    // (so we don't swallow keys meant for other windows). Forward keydown/keyup.
    const canvasRoot = bootCanvas.getRootNode() as ShadowRoot | Document;
    const hasFocus = () => bootCanvas.isConnected && canvasRoot.activeElement === bootCanvas;
    const sendKey = (kind: string, ev: KeyboardEvent) => {
      if (!hasFocus()) return;
      ev.preventDefault();
      worker.postMessage({
        type: "input",
        ev: "key",
        kind,
        key: ev.key,
        code: ev.code,
        keyCode: ev.keyCode,
        charCode: 0,
        location: ev.location,
        repeat: ev.repeat,
        ctrl: ev.ctrlKey,
        shift: ev.shiftKey,
        alt: ev.altKey,
        meta: ev.metaKey,
      });
    };
    const onKeyDown = (ev: KeyboardEvent) => sendKey("keydown", ev);
    const onKeyUp = (ev: KeyboardEvent) => sendKey("keyup", ev);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    cleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    });

    await ready;
    onProgress?.({ label: "Ready", received: 1, total: 1 });

    const rootHost = "host" in canvasRoot ? canvasRoot.host : null;
    const win = ((rootHost as Element | null) || bootCanvas).closest?.(
      WINDOW_SEL,
    ) as HTMLElement | null;
    const handle: EngineHandle = {
      worker,
      canvas: bootCanvas,
      win,
      getAudioContext: () => audioCtx,
      _cleanups: cleanups,
      _closeAudio: () => {
        try {
          audioCtx?.close();
        } catch {
          /* already closed */
        }
        audioCtx = null;
      },
      destroy() {
        shutdownEngine();
      },
    };
    engineHandle = handle;

    // Focus the canvas so keyboard routes here; refocus on pointer activity.
    bootCanvas.focus?.({ preventScroll: true });
    if (win) {
      const refocus = () => {
        if (bootCanvas.isConnected && canvasRoot.activeElement !== bootCanvas)
          bootCanvas.focus?.({ preventScroll: true });
      };
      win.addEventListener("pointerdown", refocus, true);
      cleanups.push(() => win.removeEventListener("pointerdown", refocus, true));
    }
    return handle;
  })().catch((err: unknown) => {
    bootPromise = null;
    throw err;
  });

  return bootPromise;
}

export function shutdownEngine(): void {
  if (!engineHandle) return;
  const h = engineHandle;
  engineHandle = null;
  bootPromise = null;

  for (const fn of h._cleanups || []) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  // Ask the worker to flush saves, then terminate. Don't wait long — IndexedDB
  // transactions survive worker.terminate().
  try {
    h.worker.postMessage({ type: "quit" });
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      h.worker.terminate();
    } catch {
      /* ignore */
    }
  }, 300);
  h._closeAudio?.();
  releaseSlot("scummvm");
}
