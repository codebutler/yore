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
// This host: transfers an OffscreenCanvas (TIC-80 WebGL-renders into it),
// forwards input, plays the PCM the worker ships out (a worker has no
// AudioContext), and owns the persist-dir MIRROR. TIC-80's filesystem lives in
// the worker, but createVfsMirror + index.js expect a SYNCHRONOUS bridge — so we
// keep a shadow copy of the persist tree here (the worker posts it after every
// save), serve sync reads from the shadow, and forward writes to the worker.
//
// DOM-typed driver (js/apps/tic80/engine.ts): checked with the real `dom` lib
// by tsconfig.drivers.json (whose `files` list also exempts it from the
// no-DOM gate), zero `any` — see .claude/rules/gui-apps.md's ".hostEl() host
// + driver" seam. tic80-window.ts imports this module's real exported types
// (`FsBridge`, `EngineInstance`) instead of redeclaring them locally.

import { diffSnapshots } from "./fs-snapshot.js";
import { releaseSlot } from "../../emscripten-slot.js";

const WORKER_URL = new URL("./tic80-worker.js", import.meta.url);
const BASE = new URL("../../../", import.meta.url).href;

// TIC-80's full frame (240×136 screen + built-in border) — the 16:9 aspect the
// displayed canvas is always fitted to.
const FRAME_W = 256;
const FRAME_H = 144;

// The synchronous bridge createVfsMirror (and the driver's onPersistReady
// seed) drives against — a shadow copy of the worker-owned persist tree.
export interface FsBridge {
  readFile(rel: string): Uint8Array | null;
  writeFile(rel: string, bytes: Uint8Array): void;
  mkdir(rel: string): void;
  removePath(rel: string): void;
  dirExists(rel: string): boolean;
}

export interface EngineInstance {
  module: null;
  canvas: HTMLCanvasElement;
  worker: Worker;
  bridge: FsBridge;
  readonly snapshot: Map<string, Uint8Array>;
  resetSnapshot(): void;
  persistReady: Promise<void>;
  consoleReady: Promise<void>;
  _audio: { close(): void };
  _cleanups: (() => void)[];
}

type OnPersistReady = (inst: EngineInstance) => void;
type SnapshotChange = { kind: "write" | "delete"; path: string };
type OnChanges = (changes: SnapshotChange[]) => void;

let instance: EngineInstance | null = null; // { module, canvas, bridge, snapshot, persistReady, consoleReady, … }
let bootPromise: Promise<EngineInstance> | null = null;

export function getInstance(): EngineInstance | null {
  return instance;
}

export interface BootEngineOptions {
  canvas?: HTMLCanvasElement;
  onPersistReady?: OnPersistReady | null;
  onChanges?: OnChanges | null;
}

/** Boot TIC-80 onto `canvas`, off the main thread. */
export async function bootEngine({
  canvas,
  onPersistReady = null,
  onChanges = null,
}: BootEngineOptions = {}): Promise<EngineInstance> {
  if (instance) return instance;
  if (bootPromise) return bootPromise;
  if (!canvas) throw new Error("bootEngine: canvas is required");
  const bootCanvas = canvas;

  bootPromise = (async () => {
    const offscreen = bootCanvas.transferControlToOffscreen();
    const worker = new Worker(WORKER_URL);

    // ── shadow of the persist tree (rel → bytes) backing the sync bridge ─────
    let shadow = new Map<string, Uint8Array>();
    const dirExists = (rel: string): boolean => {
      if (!rel) return true;
      for (const k of shadow.keys()) if (k === rel || k.startsWith(rel + "/")) return true;
      return false;
    };
    const bridge: FsBridge = {
      readFile: (rel) => (rel ? (shadow.get(rel) ?? null) : null),
      writeFile: (rel, bytes) => {
        if (!rel) return;
        shadow.set(rel, bytes); // pre-update so the next diff won't echo it back out
        worker.postMessage({ type: "fs-write", rel, bytes });
      },
      mkdir: (rel) => rel && worker.postMessage({ type: "fs-mkdir", rel }),
      removePath: (rel) => {
        if (!rel) return;
        const toDel: string[] = [];
        for (const k of shadow.keys()) if (k === rel || k.startsWith(rel + "/")) toDel.push(k);
        for (const k of toDel) shadow.delete(k);
        worker.postMessage({ type: "fs-remove", rel });
      },
      dirExists,
    };

    // ── main-thread audio: schedule the worker's PCM gaplessly ───────────────
    let audioCtx: AudioContext | null = null;
    let nextAudioTime = 0;
    const playPCM = (sampleRate: number, channels: Float32Array<ArrayBuffer>[]): void => {
      if (!audioCtx) {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      const frames = channels[0]?.length || 0;
      if (!frames) return;
      const buf = audioCtx.createBuffer(channels.length, frames, sampleRate);
      for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
      const src = audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(audioCtx.destination);
      const now = audioCtx.currentTime;
      if (nextAudioTime < now + 0.02) nextAudioTime = now + 0.06;
      if (nextAudioTime > now + 0.5) return;
      src.start(nextAudioTime);
      nextAudioTime += frames / sampleRate;
    };

    // ── boot / persist handshakes ────────────────────────────────────────────
    let readyResolve!: () => void;
    let persistReadyResolve!: () => void;
    let consoleReadyResolve!: () => void;
    const ready = new Promise<void>((res, rej) => {
      readyResolve = res;
      setTimeout(() => rej(new Error("tic80: worker never became ready")), 60_000);
    });
    const inst: EngineInstance = {
      module: null,
      canvas: bootCanvas,
      worker,
      bridge,
      get snapshot() {
        return shadow;
      },
      resetSnapshot() {
        /* shadow is already baselined from the worker's tree */
      },
      persistReady: new Promise((r) => {
        persistReadyResolve = r;
      }),
      consoleReady: new Promise((r) => {
        consoleReadyResolve = r;
      }),
      _audio: {
        close: () => {
          try {
            audioCtx?.close();
          } catch {
            /* already closed */
          }
          audioCtx = null;
        },
      },
      _cleanups: [],
    };

    const toMap = (tree: [string, Uint8Array][]) => new Map(tree);
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as {
        type: string;
        tree?: [string, Uint8Array][];
        sampleRate?: number;
        channels?: Float32Array<ArrayBuffer>[];
        text?: string;
      };
      switch (m.type) {
        case "ready":
          readyResolve();
          break;
        case "console-ready":
          consoleReadyResolve();
          break;
        case "persist-ready":
          // Worker hydrated IDBFS + sent the current persist tree. Baseline the
          // shadow, run the seed reconcile (index.js writes VFS carts in via the
          // bridge), then resolve persistReady.
          shadow = toMap(m.tree || []);
          try {
            onPersistReady?.(inst);
          } catch (err) {
            console.warn("[tic80] persist seed:", err);
          }
          persistReadyResolve();
          break;
        case "fstree": {
          // A save happened: diff the new tree against the shadow → mirror the
          // changes out to the VFS. Inbound writes already updated the shadow,
          // so they don't echo back.
          const next = toMap(m.tree || []);
          const changes = diffSnapshots(shadow, next) as SnapshotChange[];
          shadow = next;
          if (changes.length) {
            try {
              onChanges?.(changes);
            } catch (err) {
              console.warn("[tic80] onChanges:", err);
            }
          }
          break;
        }
        case "audio":
          if (m.sampleRate != null && m.channels) playPCM(m.sampleRate, m.channels);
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

    worker.postMessage({ type: "boot", canvas: offscreen, base: BASE }, [offscreen]);

    // ── input forwarding ─────────────────────────────────────────────────────
    const buttons = [false, false, false];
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
    inst._cleanups.push(() => {
      bootCanvas.removeEventListener("mousemove", onMove);
      bootCanvas.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      bootCanvas.removeEventListener("wheel", onWheel);
    });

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
    inst._cleanups.push(() => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    });

    await ready;

    // Sizing: the canvas always displays at TIC-80's 16:9 frame, aspect-fitted
    // inside the stage (which letterboxes). The OffscreenCanvas backing is
    // worker-owned (TIC-80 drives it); here we only size the CSS box. No SDL
    // resize dispatch — SDL isn't on this thread to hear it; CSS scaling of the
    // worker-rendered frame is nearest-neighbor on chunky pixels, which is fine.
    const stage = bootCanvas.parentElement;
    const fitBox = () => {
      if (!stage || !bootCanvas.isConnected) return;
      const s = Math.min(stage.clientWidth / FRAME_W, stage.clientHeight / FRAME_H);
      if (s <= 0) return;
      bootCanvas.style.setProperty("width", Math.round(FRAME_W * s) + "px", "important");
      bootCanvas.style.setProperty("height", Math.round(FRAME_H * s) + "px", "important");
    };
    fitBox();
    const ro = new ResizeObserver(fitBox);
    if (stage) ro.observe(stage);
    inst._cleanups.push(() => {
      try {
        ro.disconnect();
      } catch {
        /* ignore */
      }
    });

    instance = inst;
    bootCanvas.focus?.({ preventScroll: true });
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
  inst._audio?.close();
  releaseSlot("tic80");
}

// Type a console command (load/run a cart) — forwarded to the worker, which
// synthesizes held keydown/keyup events into SDL.
export function typeCommand(text: string): void {
  instance?.worker.postMessage({ type: "keys", text });
}
