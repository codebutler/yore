// ScummVM engine host — runs the wasm OFF the main thread (issue #280).
//
// ScummVM's emscripten port is a single-threaded ASYNCIFY build. Rather than
// PROXY_TO_PTHREAD (which promotes its cooperative audio/timer callbacks into
// real pthreads that deadlock on mutexes the port treats as no-ops), we run the
// stock single-threaded build inside ONE dedicated Web Worker
// (js/apps/scummvm/scummvm-worker.ts). The worker is the wasm's only thread, so
// it stays single-threaded (no deadlock) while moving off the browser main
// thread. This host:
//   - transfers an OffscreenCanvas to the worker via `EngineHost.transferToWorker()`
//     (SDL renders into it; it displays on the <canvas> here automatically),
//   - forwards keyboard/mouse to the worker (DOM events don't fire in a worker),
//   - plays the PCM the worker ships out on a real main-thread AudioContext
//     (a worker has no AudioContext) — via `sdk/platform/audio.ts`'s
//     `createPcmStream`, the "loose audio seam" this DOM-free file holds
//     `AudioContext` behind (see `.claude/rules/gui-apps.md` §"Apps are DOM-free"),
//   - owns lifecycle: teardown terminates the worker; relaunch spawns a fresh
//     one (the wasm can't be re-instantiated in place; the OffscreenCanvas
//     transfer is also one-shot per canvas — `EngineHost.teardown()`'s
//     clone/replace step is what hands the next launch a fresh, untransferred
//     canvas).
//
// Saves persist via IDBFS *inside the worker* (IndexedDB works in workers); this
// host only asks the worker to flush on teardown. The bundled games + /data
// support set are listed in games.ts / DATA_FILES and fetched by the worker.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Canvas creation/attrs/wiring, the getElementById shim,
// the "external" (user-resizable) sizing choreography, the refocus guard, and
// title routing all live in `sdk/platform/engine-host.ts` (`EngineHost`) —
// this file drives it through its typed, DOM-free surface only (`Worker`/
// `OffscreenCanvas`/`MessageEvent` are legal here too: both are declared in
// TypeScript's `webworker` lib, the same lib this file's no-DOM gate compiles
// against). scummvm-window.ts (also DOM-free now) imports this module's real
// exported types instead of casting `as unknown as` a local interface.
// scummvm-worker.ts / games.ts stay classic/program modules (the worker +
// bundled-game seeding).

import { GAMES } from "./games.ts";
import { ensureVfsDir } from "../../wasm-fs/index.ts";
import { releaseSlot } from "../../emscripten-slot.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import * as vfs from "../../vfs/index.ts";
import { createPcmStream } from "../../../sdk/platform/audio.ts";
import {
  onGlobalKeys,
  type Dispose,
  type KeySample,
  onElementPointerStream,
  onElementWheel,
} from "../../../sdk/platform/dom.ts";
import type { EngineHost } from "../../../sdk/platform/engine-host.ts";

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
  host: EngineHost;
  cleanups: Dispose[];
  closeAudio(): void;
  destroy(): void;
}

let engineHandle: EngineHandle | null = null; // resolved after bootEngine()
let bootPromise: Promise<EngineHandle> | null = null; // in-flight boot, dedup'd across callers

export function getEngine(): EngineHandle | null {
  return engineHandle;
}

// resumeEngine kept as a no-op so index.ts can import it unchanged.
export function resumeEngine(): void {}

export interface BootEngineOptions {
  /** The engine-host driving the canvas + resize/teardown lifecycle — built
   *  once by scummvm-window.ts at driver-construction time. */
  host: EngineHost;
  onProgress?: OnProgress | null;
}

export async function bootEngine({
  host,
  onProgress = null,
}: BootEngineOptions): Promise<EngineHandle> {
  if (engineHandle) return engineHandle;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    onProgress?.({ label: "Loading ScummVM…", received: 0, total: 1 });

    // Ensure the user games folder exists; the worker mounts it live at /vfs via
    // VFSFS (no bulk copy — see the servicer below).
    await ensureVfsDir(USER_GAMES_DIR).catch((e: unknown) =>
      console.warn("[scummvm] /Home/Games ensure failed:", e),
    );

    // The canvas can only ever be transferred once — EngineHost.teardown()'s
    // canvas clone/replace is what makes a subsequent launch's transfer work.
    const offscreen = host.transferToWorker();
    const worker = new Worker(WORKER_URL);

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
          if (m.sampleRate != null && m.channels) pcm.play(m.sampleRate, m.channels);
          break;
        case "title":
          host.setWindowTitle(m.text || "ScummVM");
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

    // ── input forwarding: typed samples here → injected into SDL in the worker ──
    const cleanups: Dispose[] = [];
    // Evict the servicer's read-cache when /Home/Games changes under us (a game
    // added/removed in Filer while playing), so the guest never reads stale data.
    cleanups.push(
      vfs.subscribe(USER_GAMES_DIR, (e) => {
        if (e.path) backing.invalidatePath(e.path);
      }),
    );

    const canvas = host.canvasEl();
    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (clientX: number, clientY: number) => {
      const r = canvas.getBoundingClientRect();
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
    cleanups.push(
      onElementPointerStream(canvas, {
        capture: true,
        onDown: (p) => {
          canvas.focus();
          if (p.button < 3) buttons[p.button] = true;
          sendMouse("mousedown", p.clientX, p.clientY, p.button, p);
        },
        onMove: (p) => sendMouse("mousemove", p.clientX, p.clientY, 0, p),
        onUp: (p) => {
          if (p.button < 3) buttons[p.button] = false;
          sendMouse("mouseup", p.clientX, p.clientY, p.button, p);
        },
      }),
    );
    cleanups.push(
      onElementWheel(canvas, (w) => {
        w.preventDefault();
        const { fx, fy } = frac(w.x, w.y);
        worker.postMessage({ type: "input", ev: "mouse", kind: "wheel", fx, fy, deltaY: w.dy });
      }),
    );

    // Keyboard: only while the ScummVM canvas holds focus (so we don't swallow
    // keys meant for other windows). Register the focus/blur tracker BEFORE
    // the transfer's `installRefocusGuard()` grabs focus below, so the very
    // first grab is observed. Forward keydown/keyup.
    let hasFocus = false;
    cleanups.push(
      (() => {
        const controller = new AbortController();
        canvas.addEventListener("focus", () => (hasFocus = true), { signal: controller.signal });
        return () => controller.abort();
      })(),
    );
    cleanups.push(
      (() => {
        const controller = new AbortController();
        canvas.addEventListener("blur", () => (hasFocus = false), { signal: controller.signal });
        return () => controller.abort();
      })(),
    );
    const sendKey = (k: KeySample) => {
      if (!hasFocus) return;
      k.preventDefault();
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
        ctrl: k.ctrl,
        shift: k.shift,
        alt: k.alt,
        meta: k.meta,
      });
    };
    cleanups.push(onGlobalKeys(sendKey));

    await ready;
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

    // Focus the canvas so keyboard routes here; refocus on pointer activity.
    host.focus();
    host.installRefocusGuard();

    return handle;
  })().catch((err: unknown) => {
    bootPromise = null;
    throw err;
  });

  return bootPromise;
}

export async function shutdownEngine(): Promise<void> {
  if (!engineHandle) return;
  const h = engineHandle;
  engineHandle = null;
  bootPromise = null;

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
  await h.host.teardown();
  releaseSlot("scummvm");
}
