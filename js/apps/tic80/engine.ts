// TIC-80 engine host — runs the wasm OFF the main thread (issue #280).
//
// TIC-80's emscripten port is a single-threaded build (emscripten_set_main_loop,
// no pthreads/ASYNCIFY). Like ScummVM, we run it inside ONE dedicated Web Worker
// (tic80-worker.js) rather than PROXY_TO_PTHREAD — single-threaded in a worker,
// so no deadlock, main thread free. No from-source rebuild: the prebuilt
// classic-script glue works in the worker because each launch is a fresh worker
// (globals don't collide across launches), which also sidesteps the old
// dpr-resize bug (no browser-resize machinery reaches the worker).
//
// This host: receives an OffscreenCanvas from the driver (TIC-80 WebGL-renders
// into it), plays the PCM the worker ships out (a worker has no AudioContext)
// via a callback, and OWNS THE VFS SERVICER. TIC-80's filesystem is a live VFSFS
// mount in the worker (#660): its SyncVfsClient blocks the worker on
// Atomics.wait while THIS thread services the async desktop VFS over the shared
// SAB — no snapshot, no mirror, no diff. Guest FS ops route through
// `routeByTopSegment`: carts → /Home/TIC-80, engine config (.local/.tic80config)
// → a hidden /Home/Library/TIC-80.
//
// DOM-free app code: no DOM APIs, no HTMLElement, no audio context creation.
// Input forwarding, canvas sizing, and audio plumbing live in the DOM driver
// (js/apps/tic80/tic80-driver.ts, registered in tsconfig.drivers.json).

import { releaseSlot } from "../../emscripten-slot.ts";
import { createSab, createServicer } from "../../kernel/wasi/futex.ts";
import { vfsSyncBacking } from "../../sync-fs/vfs-backing.ts";
import { routeByTopSegment } from "../../sync-fs/route-backing.ts";
import * as vfs from "../../vfs/index.ts";

const WORKER_URL = new URL("./tic80-worker.ts", import.meta.url);
const BASE = new URL("../../../", import.meta.url).href;

// The VFS folder the guest's carts live in, and the hidden folder its engine
// config is diverted to (kept out of the user-facing carts folder).
const TIC_DIR = "/Home/TIC-80";
const LIBRARY_DIR = "/Home/Library/TIC-80";
const LOCAL_NAMES = new Set([".local", ".tic80config"]);

// TIC-80's full frame (240×136 screen + built-in border) — the 16:9 aspect the
// displayed canvas is always fitted to. (Used in the driver for sizing calculations.)

export interface EngineInstance {
  worker: Worker;
  consoleReady: Promise<void>;
  _cleanups: (() => void)[];
}

let instance: EngineInstance | null = null;
let bootPromise: Promise<EngineInstance> | null = null;

export function getInstance(): EngineInstance | null {
  return instance;
}

export interface BootEngineOptions {
  canvas?: unknown;
  playAudio?: (sampleRate: number, channels: unknown[]) => void;
}

/** Boot TIC-80 off the main thread. */
export async function bootEngine({
  canvas,
  playAudio,
}: BootEngineOptions = {}): Promise<EngineInstance> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const bootCanvas = canvas;

  bootPromise = (async () => {
    // Cast to a minimal interface to access transferControlToOffscreen without using 'any'
    const offscreen = (
      bootCanvas as { transferControlToOffscreen(): OffscreenCanvas }
    ).transferControlToOffscreen();
    const worker = new Worker(WORKER_URL);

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

    // ── audio: delegate PCM playback to the driver's callback ────────────────
    // The driver handles AudioContext creation and scheduling since it owns the
    // main thread and can create audio contexts. We just forward the PCM data.

    // ── boot / console handshakes ────────────────────────────────────────────
    let readyResolve!: () => void;
    let consoleReadyResolve!: () => void;
    const ready = new Promise<void>((res, rej) => {
      readyResolve = res;
      setTimeout(() => rej(new Error("tic80: worker never became ready")), 60_000);
    });
    const inst: EngineInstance = {
      worker,
      consoleReady: new Promise((r) => {
        consoleReadyResolve = r;
      }),
      _cleanups: [],
    };

    // Evict each servicer read-cache when its VFS subtree changes under us (a
    // cart added/removed in Filer while playing) so the guest never sees stale
    // bytes; the guest's own writes stay self-consistent through the cache.
    inst._cleanups.push(
      vfs.subscribe(TIC_DIR, (e) => {
        if (e.path) mainBacking.invalidatePath(e.path);
      }),
    );
    inst._cleanups.push(
      vfs.subscribe(LIBRARY_DIR, (e) => {
        if (e.path) localBacking.invalidatePath(e.path);
      }),
    );

    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        sampleRate?: number;
        channels?: unknown[];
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
          if (m.sampleRate != null && m.channels && playAudio) {
            playAudio(m.sampleRate, m.channels);
          }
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

    // Input forwarding and canvas sizing are handled by the DOM driver
    // (tic80-driver.ts), which owns the HTMLCanvasElement and DOM operations.

    await ready;

    instance = inst;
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
  releaseSlot("tic80");
}

// Type a console command (load/run a cart) — forwarded to the worker, which
// synthesizes held keydown/keyup events into SDL.
export function typeCommand(text: string): void {
  instance?.worker.postMessage({ type: "keys", text });
}
