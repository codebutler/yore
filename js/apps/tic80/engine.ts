// TIC-80 engine host — runs the wasm OFF the main thread (issue #280).
//
// TIC-80's emscripten port is a single-threaded build (emscripten_set_main_loop,
// no pthreads/ASYNCIFY). Like ScummVM, we run it inside ONE dedicated Web Worker
// (tic80-worker.ts) rather than PROXY_TO_PTHREAD — single-threaded in a worker,
// so no deadlock, main thread free. No from-source rebuild: the prebuilt
// classic-script glue works in the worker because each launch is a fresh worker
// (globals don't collide across launches), which also sidesteps the old
// dpr-resize bug (no browser-resize machinery reaches the worker).
//
// This host:
//   - transfers the window's canvas to the worker as an OffscreenCanvas via
//     `EngineHost.takeOffscreen()` (TIC-80 WebGL-renders into it),
//   - forwards keyboard/mouse to the worker (DOM events don't fire in a worker),
//   - plays the PCM the worker ships out on a real main-thread AudioContext
//     (a worker has no AudioContext) — via `sdk/platform/audio.ts`'s
//     `createPcmStream`, the platform audio seam this DOM-free file holds
//     `AudioContext` behind (see `.claude/rules/gui-apps.md` §"Apps are
//     DOM-free"),
//   - OWNS THE VFS SERVICER. TIC-80's filesystem is a live VFSFS mount in the
//     worker (#660): its SyncVfsClient blocks the worker on Atomics.wait while
//     THIS thread services the async desktop VFS over the shared SAB — no
//     snapshot, no mirror, no diff. Guest FS ops route through
//     `routeByTopSegment`: carts → /Home/TIC-80, engine config
//     (.local/.tic80config) → a hidden /Home/Library/TIC-80.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. Canvas creation/attrs, the OffscreenCanvas handoff, the
// focus + refocus-guard wiring and the CSS-box sizing all live in
// `sdk/platform/engine-host.ts` (`EngineHost`) — this file drives it through
// its typed, DOM-free surface only (`Worker`/`OffscreenCanvas`/`MessageEvent`
// are legal here too: all are declared in TypeScript's `webworker` lib, the
// same lib this file's no-DOM gate compiles against). tic80-window.ts (the
// window chrome + boot/reboot driver, also DOM-free) builds that host;
// tic80-worker.ts stays the classic worker that runs the engine + mounts VFSFS.

import { releaseSlot } from "../../emscripten-slot.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import { routeByTopSegment } from "../../sync-fs/route-backing.ts";
import * as vfs from "../../vfs/index.ts";
import { createPcmStream } from "../../../sdk/platform/audio.ts";
import {
  onGlobalKeys,
  onGlobalPointerStream,
  type Dispose,
  type KeySample,
  type PointerSample,
  type WheelSample,
  onElementPointerStream,
  onElementWheel,
  elementHasFocus,
} from "../../../sdk/platform/dom.ts";
import type { EngineHost } from "../../../sdk/platform/engine-host.ts";

const WORKER_URL = new URL("./tic80-worker.ts", import.meta.url);
const BASE = new URL("../../../", import.meta.url).href;

// The VFS folder the guest's carts live in, and the hidden folder its engine
// config is diverted to (kept out of the user-facing carts folder).
const TIC_DIR = "/Home/TIC-80";
const LIBRARY_DIR = "/Home/Library/TIC-80";
const LOCAL_NAMES = new Set([".local", ".tic80config"]);

export interface EngineInstance {
  /** The engine-host owning this launch's canvas — built by tic80-window.ts,
   *  fresh per boot (a transferred canvas can't be transferred again). */
  host: EngineHost;
  worker: Worker;
  consoleReady: Promise<void>;
  _cleanups: Dispose[];
  closeAudio(): void;
}

let instance: EngineInstance | null = null;
let bootPromise: Promise<EngineInstance> | null = null;

export function getInstance(): EngineInstance | null {
  return instance;
}

export interface BootEngineOptions {
  /** The engine-host driving the canvas + focus lifecycle — built per boot by
   *  tic80-window.ts. */
  host: EngineHost;
}

/** Boot TIC-80 off the main thread. */
export async function bootEngine({ host }: BootEngineOptions): Promise<EngineInstance> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    // The canvas surface is handed off whole: TIC-80 renders into the
    // transferred OffscreenCanvas inside the worker, so this thread needs the
    // element only for input coordinates and focus, never a 2d context.
    const canvasEl = host.canvasEl();
    const offscreen = host.takeOffscreen();
    const worker = new Worker(WORKER_URL);
    const cleanups: Dispose[] = [];

    // ── VFS servicer: the worker's VFSFS client blocks on Atomics.wait over
    //    this SAB; we service each request against the async desktop VFS and
    //    Atomics.notify the worker. Config names divert to the hidden Library
    //    folder so they never appear in the user's carts folder. ───────────────
    const sab = createSab();
    const mainBacking = vfsSyncBacking(vfs, TIC_DIR);
    const localBacking = vfsSyncBacking(vfs, LIBRARY_DIR);
    const backing = routeByTopSegment({
      main: mainBacking,
      local: localBacking,
      localNames: LOCAL_NAMES,
    });
    const servicer = createServicer(sab, backing);

    // ── main-thread audio: schedule the worker's PCM gaplessly ───────────────
    const pcm = createPcmStream();

    // ── boot / console handshakes ────────────────────────────────────────────
    let readyResolve!: () => void;
    let consoleReadyResolve!: () => void;
    const ready = new Promise<void>((res, rej) => {
      readyResolve = res;
      setTimeout(() => rej(new Error("tic80: worker never became ready")), 60_000);
    });
    const consoleReady = new Promise<void>((r) => {
      consoleReadyResolve = r;
    });

    // Evict each servicer read-cache when its VFS subtree changes under us (a
    // cart added/removed in Filer while playing) so the guest never sees stale
    // bytes; the guest's own writes stay self-consistent through the cache.
    cleanups.push(
      vfs.subscribe(TIC_DIR, (e) => {
        if (e.path) mainBacking.invalidatePath(e.path);
      }),
    );
    cleanups.push(
      vfs.subscribe(LIBRARY_DIR, (e) => {
        if (e.path) localBacking.invalidatePath(e.path);
      }),
    );

    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        sampleRate?: number;
        channels?: Float32Array<ArrayBuffer>[];
        text?: string;
      };
      switch (m.type) {
        case "go":
          // The worker's VFSFS client is parked on Atomics.wait — service the
          // pending FS request against the async VFS and notify it back.
          void servicer.service();
          break;
        case "ready":
          readyResolve();
          break;
        case "console-ready":
          consoleReadyResolve();
          break;
        case "audio":
          if (m.sampleRate != null && m.channels) pcm.play(m.sampleRate, m.channels);
          break;
        case "log":
          console.log("[tic80]", m.text);
          break;
        case "err":
          console.warn("[tic80]", m.text);
          break;
      }
    };
    worker.onerror = (e: ErrorEvent) => console.warn("[tic80 worker]", e.message);

    // The SAB is SHARED (not transferred); the OffscreenCanvas is transferred.
    worker.postMessage({ type: "boot", canvas: offscreen, base: BASE, sab }, [offscreen]);

    // ── input forwarding: platform samples here → injected into SDL in the worker ──
    const buttons = [false, false, false]; // left, middle, right
    const buttonsMask = () => (buttons[0] ? 1 : 0) | (buttons[1] ? 4 : 0) | (buttons[2] ? 2 : 0);
    const frac = (clientX: number, clientY: number) => {
      const r = canvasEl.getBoundingClientRect();
      return { fx: (clientX - r.left) / r.width, fy: (clientY - r.top) / r.height };
    };
    const sendMouse = (kind: string, p: PointerSample, button?: number) => {
      const { fx, fy } = frac(p.clientX, p.clientY);
      worker.postMessage({
        type: "input",
        ev: "mouse",
        kind,
        fx,
        fy,
        button: button ?? 0,
        buttons: buttonsMask(),
        ctrl: p.ctrl,
        shift: p.shift,
        alt: p.alt,
        meta: p.meta,
      });
    };

    cleanups.push(
      onElementPointerStream(canvasEl, {
        onMove: (p) => sendMouse("mousemove", p),
        onDown: (p) => {
          canvasEl.focus();
          if (p.button < 3) buttons[p.button] = true;
          sendMouse("mousedown", p, p.button);
        },
      }),
    );

    // Global mouseup (can fire outside the canvas — the classic driver listened
    // on `window` for exactly this).
    cleanups.push(
      onGlobalPointerStream({
        onUp: (p) => {
          if (p.button < 3) buttons[p.button] = false;
          sendMouse("mouseup", p, p.button);
        },
      }),
    );

    cleanups.push(
      onElementWheel(canvasEl, (w: WheelSample) => {
        // preventDefault() only (never consume()) — the classic handler
        // suppressed the page scroll without stopping propagation. `rawDy` is
        // the browser's verbatim deltaY, which is what the guest protocol
        // forwards (`dy` is deltaMode-normalized and would be up to 16x off).
        w.preventDefault();
        const { fx, fy } = frac(w.x, w.y);
        worker.postMessage({ type: "input", ev: "mouse", kind: "wheel", fx, fy, deltaY: w.rawDy });
      }),
    );

    // Keyboard: window-wide, gated on the canvas holding DOM focus (matches the
    // classic single-listener-per-window shape — SDL lives in the worker, so
    // nothing else observes these keys for us).
    const sendKey = (k: KeySample) => {
      if (!elementHasFocus(canvasEl)) return;
      // preventDefault() only, BEFORE the post — never consume(): the classic
      // handler let the key keep propagating to every other listener, and
      // onGlobalKeys registers capture-phase on `window`, so a
      // stopPropagation() here would sever the whole desktop's key path
      // whenever the TIC-80 canvas holds focus.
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

    const inst: EngineInstance = {
      host,
      worker,
      consoleReady,
      _cleanups: cleanups,
      closeAudio: () => pcm.close(),
    };
    instance = inst;

    // Focus the canvas so keyboard routes here; the refocus guard is
    // driver-lifetime (tic80-window.ts installs it the moment the canvas
    // exists, so it covers a failed boot too).
    queueMicrotask(() => host.focus());
    return inst;
  })().catch((err: unknown) => {
    bootPromise = null;
    throw err;
  });

  return bootPromise;
}

export function shutdownEngine(): void {
  const inst = instance;
  instance = null;
  bootPromise = null;
  if (!inst) return;
  for (const fn of inst._cleanups || []) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  try {
    inst.worker.postMessage({ type: "quit" });
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    try {
      inst.worker.terminate();
    } catch {
      /* ignore */
    }
  }, 300);
  inst.closeAudio();
  releaseSlot("tic80");
}

// Type a console command (load/run a cart) — forwarded to the worker, which
// synthesizes held keydown/keyup events into SDL.
export function typeCommand(text: string): void {
  instance?.worker.postMessage({ type: "keys", text });
}
