// ScummVM engine host — runs the wasm OFF the main thread (issue #280).
//
// ScummVM's emscripten port is a single-threaded ASYNCIFY build. Rather than
// PROXY_TO_PTHREAD (which promotes its cooperative audio/timer callbacks into
// real pthreads that deadlock on mutexes the port treats as no-ops), we run the
// stock single-threaded build inside ONE dedicated Web Worker
// (js/apps/scummvm/scummvm-worker.ts). The worker is the wasm's only thread, so
// it stays single-threaded (no deadlock) while moving off the browser main
// thread. This host:
//   - transfers the retained Canvas surface to the worker as an OffscreenCanvas
//     (SDL renders into it; it displays on the <canvas> here automatically),
//   - forwards keyboard/mouse to the worker (DOM events don't fire in a worker),
//   - plays the PCM the worker ships out on a real main-thread AudioContext
//     (a worker has no AudioContext) — via `sdk/platform/audio.ts`'s
//     `createPcmStream`, the "loose audio seam" this DOM-free file holds
//     `AudioContext` behind (see `.claude/rules/gui-apps.md` §"Apps are DOM-free"),
//   - owns lifecycle: teardown terminates the worker; relaunch spawns a fresh
//     one (the wasm can't be re-instantiated in place; the OffscreenCanvas
//     transfer is also one-shot per canvas, so the window driver creates a
//     fresh retained Canvas for every boot).
//
// Saves persist via IDBFS *inside the worker* (IndexedDB works in workers); this
// host only asks the worker to flush on teardown. The bundled games + /data
// support set are listed in games.ts / DATA_FILES and fetched by the worker.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Canvas realization, external CSS sizing, focus/refocus,
// input routing, and the OffscreenCanvas handoff live behind the retained
// Canvas capability. This file drives typed, DOM-free commands/events only (`Worker`/
// `OffscreenCanvas`/`MessageEvent` are legal here too: both are declared in
// TypeScript's `webworker` lib, the same lib this file's no-DOM gate compiles
// against). scummvm-window.ts (also DOM-free now) imports this module's real
// exported types instead of casting `as unknown as` a local interface.
// scummvm-worker.ts / games.ts stay classic/program modules (the worker +
// bundled-game seeding).

import { GAMES } from "./games.ts";
import { ensureVfsDir } from "../../../sdk/lib/wasm-fs.ts";
import { releaseSlot } from "../../../sdk/lib/emscripten/internal/emscripten-slot.ts";
import { createSab, createServicer } from "../../../sdk/system/kernel/futex.ts";
import { vfsSyncBacking } from "../../../sdk/lib/wasm-fs/internal/vfs-backing.ts";
import * as vfs from "../../../sdk/system/files.ts";
import { createPcmStream } from "../../../sdk/platform/audio.ts";
import type { Dispose } from "../../../sdk/platform/lifecycle.ts";
import type { Canvas } from "../../../sdk/gui/toolkit.ts";
import { postCanvasToWorker } from "../../../sdk/platform/canvas.ts";
import {
  BootCancelledError,
  createBootGate,
  type BootAttempt,
} from "../../../sdk/lib/emscripten/internal/engine-boot-gate.ts";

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
  host: Canvas;
  cleanups: Dispose[];
  closeAudio(): void;
  destroy(): void;
}

let engineHandle: EngineHandle | null = null; // resolved after bootEngine()
let bootPromise: Promise<EngineHandle> | null = null; // in-flight boot, dedup'd across callers
const bootGate = createBootGate("scummvm");

export function getEngine(): EngineHandle | null {
  return engineHandle;
}

// resumeEngine kept as a no-op so index.ts can import it unchanged.
export function resumeEngine(): void {}

export interface BootEngineOptions {
  /** Fresh retained canvas driving drawing, input, focus, and sizing. */
  host: Canvas;
  onTitle?: ((title: string) => void) | null;
  onProgress?: OnProgress | null;
}

export async function bootEngine({
  host,
  onTitle = null,
  onProgress = null,
}: BootEngineOptions): Promise<EngineHandle> {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;

  const token: BootAttempt = bootGate.begin();
  bootPromise = (async () => {
    onProgress?.({ label: "Loading ScummVM…", received: 0, total: 1 });

    // Ensure the user games folder exists; the worker mounts it live at /vfs via
    // VFSFS (no bulk copy — see the servicer below).
    await ensureVfsDir(USER_GAMES_DIR).catch((e: unknown) =>
      console.warn("[scummvm] /Home/Games ensure failed:", e),
    );
    bootGate.throwIfCancelled(token);

    // The canvas can only ever be transferred once. The window driver builds a
    // fresh retained Canvas for every boot/retry.
    const transfer = host.transferToWorker(640, 480);
    const worker = new Worker(WORKER_URL);
    const cleanups: Dispose[] = [];

    // ── VFS servicer: the worker's /vfs VFSFS client blocks on Atomics.wait
    //    over this SAB; we service each request against the async VFS
    //    (/Home/Games) and notify the worker. Saves stay on IDBFS (untouched). ──
    const sab = createSab();
    const backing = vfsSyncBacking(vfs, USER_GAMES_DIR);
    const servicer = createServicer(sab, backing);

    // ── main-thread audio: schedule the worker's PCM gaplessly ───────────────
    const pcm = createPcmStream();

    // ── boot handshake ───────────────────────────────────────────────────────
    let bootResolve!: () => void;
    let bootReject!: (e: Error) => void;
    const ready = new Promise<void>((res, rej) => {
      bootResolve = res;
      bootReject = rej;
      setTimeout(() => rej(new Error("scummvm: worker never became ready")), 60_000);
    });
    token.abort = () => {
      bootReject(new BootCancelledError("scummvm"));
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
      cleanups.length = 0;
      try {
        pcm.close();
      } catch {
        /* ignore */
      }
      try {
        worker.terminate();
      } catch {
        /* ignore */
      }
    };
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
        case "frame":
          host.workerFrameCommitted();
          break;
        case "audio":
          if (m.sampleRate != null && m.channels) pcm.play(m.sampleRate, m.channels);
          break;
        case "title":
          onTitle?.(m.text || "ScummVM");
          break;
        case "exit":
          // ScummVM quit itself (GMM "Quit") — close the yore-window.
          setTimeout(async () => {
            const { quitApp } = await import("../../../sdk/system/apps.ts");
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

    postCanvasToWorker(worker, transfer, {
      type: "boot",
      base: BASE,
      sab, // SHARED (not transferred); the platform transfers the canvas
      args: ["--savepath=/saves", "--config=/saves/scummvm.ini"],
      games: GAMES.map((g) => ({ id: g.id, files: g.files })),
      dataFiles: DATA_FILES,
      defaultIni: defaultIni(),
      displayPaced: transfer.displayPaced,
    });

    // ── input forwarding: typed samples here → injected into SDL in the worker ──
    // Evict the servicer's read-cache when /Home/Games changes under us (a game)
    // added/removed in Filer while playing), so the guest never reads stale data.
    const gamesWatch = vfs.watch(USER_GAMES_DIR, (e) => {
      if (e.path) backing.invalidatePath(e.path);
    });
    cleanups.push(() => gamesWatch.cancel());

    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (clientX: number, clientY: number) => {
      const r = host.measure();
      return { fx: (clientX - r.left) / r.width, fy: (clientY - r.top) / r.height };
    };
    const sendMouse = (
      kind: string,
      clientX: number,
      clientY: number,
      button: number,
      mods: { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean },
    ) => {
      const { fx, fy } = frac(clientX, clientY);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button,
        buttons: buttonsMask(),
        ctrl: mods.ctrl,
        shift: mods.shift,
        alt: mods.alt,
        meta: mods.meta,
      });
    };
    host.onPointerStream({
      capture: true,
      onDown: (p) => {
        host.focus();
        if (p.button < 3) buttons[p.button] = true;
        sendMouse("mousedown", p.clientX, p.clientY, p.button, p);
      },
      onMove: (p) => sendMouse("mousemove", p.clientX, p.clientY, 0, p),
      onUp: (p) => {
        if (p.button < 3) buttons[p.button] = false;
        sendMouse("mouseup", p.clientX, p.clientY, p.button, p);
      },
    });
    host.onWheel((w) => {
      const { fx, fy } = frac(w.clientX, w.clientY);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind: "wheel",
        fx,
        fy,
        deltaY: w.deltaY,
      });
      return { type: "prevent-default" };
    });

    // Keyboard events are delegated from the focused retained canvas. Its
    // keepFocused policy restores focus after window-chrome interaction.
    host.onKeyEvent((k) => {
      worker.postMessage({
        type: "input",
        ev: "key",
        kind: k.kind === "down" ? "keydown" : "keyup",
        key: k.key,
        code: k.code,
        keyCode: k.keyCode,
        charCode: 0,
        location: k.location,
        repeat: k.repeat,
        ctrl: k.modifiers.ctrl,
        shift: k.modifiers.shift,
        alt: k.modifiers.alt,
        meta: k.modifiers.meta,
      });
      return { type: "prevent-default" };
    });

    await ready;
    bootGate.throwIfCancelled(token);
    token.abort = null;
    onProgress?.({ label: "Ready", received: 1, total: 1 });

    const handle: EngineHandle = {
      worker,
      host,
      cleanups,
      closeAudio: () => pcm.close(),
      destroy() {
        void shutdownEngine();
      },
    };
    engineHandle = handle;

    // Focus the canvas so keyboard routes here. The renderer-owned
    // keepFocused policy handles subsequent window-chrome activity.
    queueMicrotask(() => {
      if (!bootGate.isCurrent(token)) return;
      host.focus();
    });

    return handle;
  })().catch((err: unknown) => {
    // Timeout / worker error still has abort set — cancel so leftover
    // worker/PCM/VFS die before the window releases the emulator slot.
    if (bootGate.isCurrent(token)) {
      bootGate.cancel();
      bootPromise = null;
    }
    throw err;
  });

  return bootPromise;
}

export async function shutdownEngine(): Promise<void> {
  bootGate.cancel();
  const h = engineHandle;
  engineHandle = null;
  bootPromise = null;
  if (!h) return;

  for (const fn of h.cleanups) {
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
  h.closeAudio();
  releaseSlot("scummvm");
}
