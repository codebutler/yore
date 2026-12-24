// ScummVM engine host — runs the wasm OFF the main thread (issue #280).
//
// ScummVM's emscripten port is a single-threaded ASYNCIFY build. Rather than
// PROXY_TO_PTHREAD (which promotes its cooperative audio/timer callbacks into
// real pthreads that deadlock on mutexes the port treats as no-ops), we run the
// stock single-threaded build inside ONE dedicated Web Worker
// (apps/scummvm/scummvm-worker.ts). The worker is the wasm's only thread, so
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
import { ensureVfsDir, vfsSyncBacking } from "../../sdk/lib/wasm-fs.ts";
import {
  releaseSlot,
  BootCancelledError,
  createBootGate,
  type BootAttempt,
} from "../../sdk/lib/emscripten.ts";
import { createSab, createServicer } from "../../sdk/system/kernel/futex.ts";
import { keepFiles } from "../../sdk/system/emulated/keep.ts";
import * as vfs from "../../sdk/system/files.ts";
import { createPcmStream } from "../../sdk/lib/engine-worker.ts";
type Dispose = () => void;
import type { Canvas } from "../../sdk/gui/toolkit.ts";
import { postCanvasToWorker } from "../../sdk/lib/engine-worker.ts";
import { commitCanvasWorkerFrame, transferCanvasToWorker } from "../../sdk/gui/canvas-surface.ts";
import { bindLegacyWorkerInput } from "../../sdk/lib/legacy-worker-input.ts";
import { workerPersistentStore } from "../../sdk/lib/worker-persistent-store.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

const userGamesDir = () => vfs.folder("games");
const saveDir = () => vfs.appDataFolder("scummvm");
const WORKER_URL = new URL("./scummvm-worker.ts", import.meta.url);
// Repo-root base the worker fetches assets against (engine.ts is 3 dirs deep).
const BASE = new URL("../../", import.meta.url).href;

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
    await ensureVfsDir(userGamesDir()).catch((e: unknown) =>
      console.warn("[scummvm] Games folder ensure failed:", e),
    );
    const nativeSaves = workerPersistentStore() === "vfs";
    if (nativeSaves) await ensureVfsDir(saveDir());
    bootGate.throwIfCancelled(token);

    // The canvas can only ever be transferred once. The window driver builds a
    // fresh retained Canvas for every boot/retry.
    const transfer = transferCanvasToWorker(host, 640, 480);
    const worker = new Worker(WORKER_URL);
    const cleanups: Dispose[] = [];

    // ── VFS servicer: the worker's /vfs VFSFS client blocks on Atomics.wait
    //    over this SAB; we service each request against the async VFS
    //    (/Home/Games) and notify the worker. Saves stay on IDBFS (untouched). ──
    const sab = createSab();
    const gamesRoot = userGamesDir();
    const backing = vfsSyncBacking(keepFiles(vfs), gamesRoot);
    const servicer = createServicer(sab, backing);
    const saveSab = nativeSaves ? createSab() : undefined;
    const saveBacking = saveSab ? vfsSyncBacking(keepFiles(vfs), saveDir()) : null;
    const saveServicer = saveSab && saveBacking ? createServicer(saveSab, saveBacking) : null;

    // ── main-thread audio: schedule the worker's PCM gaplessly ───────────────
    const pcm = createPcmStream();
    let audioClosed = false;
    const closeAudio = () => {
      if (audioClosed) return;
      audioClosed = true;
      pcm.close();
    };

    // ── boot handshake ───────────────────────────────────────────────────────
    let bootResolve!: () => void;
    let bootReject!: (e: Error) => void;
    const ready = new Promise<void>((res, rej) => {
      bootResolve = res;
      bootReject = rej;
      setTimeout(() => {
        rej(new Error("scummvm: worker never became ready"));
      }, 60_000);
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
        closeAudio();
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
        case "save-go":
          void saveServicer?.service();
          break;
        case "ready":
          bootResolve();
          break;
        case "frame":
          commitCanvasWorkerFrame(host);
          break;
        case "audio":
          if (!audioClosed && m.sampleRate != null && m.channels)
            try {
              pcm.play(m.sampleRate, m.channels);
            } catch {
              // The native output drops excess queued audio while the guest
              // remains free to advance its frame loop.
            }
          break;
        case "title":
          onTitle?.(m.text || "ScummVM");
          break;
        case "exit":
          // ScummVM quit itself (GMM "Quit") — close the yore-window.
          setTimeout(() => {
            (async () => {
              const { quitApp } = await import("../../sdk/system/apps.ts");
              return quitApp("scummvm");
            })().catch((error: unknown) => {
              console.warn("[scummvm] quit failed:", error);
            });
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
      saveSab,
      args: ["--savepath=/saves", "--config=/saves/scummvm.ini"],
      games: GAMES.map((g) => ({ id: g.id, files: g.files })),
      dataFiles: DATA_FILES,
      defaultIni: defaultIni(),
      displayPaced: transfer.displayPaced,
    });

    // ── input forwarding: typed samples here → injected into SDL in the worker ──
    // Evict the servicer's read-cache when /Home/Games changes under us (a game)
    // added/removed in Filer while playing), so the guest never reads stale data.
    const gamesWatch = vfs.watch(gamesRoot, (e) => {
      if (e.path) backing.invalidatePath(e.path);
    });
    cleanups.push(() => {
      gamesWatch.cancel();
    });

    // The SDL worker still interprets its own keyboard and mouse ABI; this
    // binding only routes accepted desktop samples and releases held input.
    cleanups.push(bindLegacyWorkerInput(host, worker, { release: "capture" }));

    await ready;
    bootGate.throwIfCancelled(token);
    token.abort = null;
    onProgress?.({ label: "Ready", received: 1, total: 1 });

    const handle: EngineHandle = {
      worker,
      host,
      cleanups,
      closeAudio,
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
  if (!h) {
    releaseSlot("scummvm");
    return;
  }

  for (const fn of h.cleanups) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  h.closeAudio();
  const worker = h.worker;
  // Give browser IDBFS its final flush. Native saves are live writes and ack
  // immediately. Keep teardown bounded if a guest is stuck in its own loop.
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, 1000);
    function finish() {
      clearTimeout(timer);
      worker.removeEventListener("message", onMessage);
      resolve();
    }
    function onMessage(event: MessageEvent<unknown>) {
      const message = event.data;
      if (
        message &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "quit-done"
      )
        finish();
    }
    worker.addEventListener("message", onMessage);
    try {
      worker.postMessage({ type: "quit" });
    } catch {
      finish();
    }
  });
  worker.terminate();
  releaseSlot("scummvm");
}
