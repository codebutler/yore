// A MilkDrop visualizer session on a retained Canvas: projectM (vendored,
// WebGL2 wasm) runs in its own module worker on the transferred canvas, with
// the Cream of the Crop preset pack, and draws one frame per display frame
// from the PCM the program hands it. The same session runs on every renderer
// and host. The program owns the policy: which preset, when, and what audio.
import type { Canvas } from "../gui/toolkit.ts";
import {
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  transferCanvasToWorker,
} from "../gui/canvas-surface.ts";
import { mountedEnvironmentOf } from "../gui/environment.ts";
import { postCanvasToWorker } from "./engine-worker.ts";
import { audioSampleRate } from "../platform/audio.ts";
import {
  clampBacking,
  freshSampleCount,
  type MilkdropBootMessage,
  type MilkdropInMessage,
  type MilkdropOutMessage,
} from "./milkdrop/protocol.ts";

/** One preset of the pack. */
export interface MilkdropPreset {
  readonly name: string;
  readonly folder: string;
}

/** MilkDrop cannot run here: no WebGL2, or the engine or its presets failed
 *  to start. The message says why, in words a person can read. */
export class MilkdropUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MilkdropUnavailableError";
  }
}

/** A running MilkDrop visualizer. */
export interface MilkdropSession {
  /** Every preset in the pack, in pack order (`load` takes an index into it). */
  readonly presets: readonly MilkdropPreset[];
  /** Switches to preset `index`, blending (`"soft"`) or cutting (`"hard"`). */
  load(index: number, transition: "soft" | "hard"): void;
  /** Hands over this frame's audio (an analyser's mono 8-bit window; `null`
   *  is silence) and the time since the last frame. */
  pushAudio(wave: Uint8Array | null, dtSeconds: number): void;
  /** The canvas's new size in CSS pixels. */
  resize(cssWidth: number, cssHeight: number): void;
  /** Nobody can see the canvas (true: its window is minimized, hidden or on
   *  another desktop), or somebody can again (false). Suspended, the session
   *  drops the audio it is handed. A canvas the platform presents (not
   *  display-paced) keeps its own clock in the worker, which only this
   *  stops. A display-paced canvas parks by itself when its frame callbacks
   *  stop, and still draws on any callback that does come (a preview of the
   *  window), so for it this changes nothing else. Call it from the window's
   *  `onSuspendedChange` either way. */
  suspend(on: boolean): void;
  /** A preset is showing (also again after the GPU context came back). */
  onPresetLoaded(fn: (index: number) => void): void;
  /** A preset was rejected; the previous one keeps running. */
  onPresetFailed(fn: (index: number, reason: string) => void): void;
  /** The engine stopped after it started; the session is over. */
  onError(fn: (error: Error) => void): void;
  /** Ends the worker and its GPU context. */
  dispose(): Promise<void>;
}

/** How far a session's first load has got: bytes of its presets download
 *  so far, of `total` when the server said (null otherwise). */
export interface MilkdropProgress {
  readonly loaded: number;
  readonly total: number | null;
}

/** What starting a session needs besides its canvas. */
export interface MilkdropOptions {
  /** Ends the session (before or after it started). */
  readonly signal: AbortSignal;
  /** Trace the worker's pipeline to the console as `[milkdrop]` lines. */
  readonly debug?: boolean;
  /** Hears the load move on, until the session starts. The first load
   *  fetches the engine and about 14 MB of presets. */
  readonly onProgress?: (progress: MilkdropProgress) => void;
  /** How long loading may go without any progress before starting fails
   *  (default 30 seconds). A slow link that keeps moving never fails. */
  readonly stallTimeoutMs?: number;
}

/** The analyser window `pushAudio(null)` stands in for. */
const SILENT_WINDOW = 2048;
/** Before the desktop's audio is up there is no sample rate; assume this. */
const FALLBACK_SAMPLE_RATE = 48000;
/** Samples kept for the worker between two frames at most. */
const MAX_QUEUED = 8192;
const STALL_TIMEOUT_MS = 30_000;
const QUIT_GRACE_MS = 300;

/** Starts MilkDrop in `canvas` (a Canvas never handed to anything else);
 *  resolves once the engine and its presets are loaded. Rejects with
 *  `MilkdropUnavailableError` when it cannot run here, and with an
 *  `AbortError` when `signal` ends it first. */
export async function startMilkdrop(
  canvas: Canvas,
  options: MilkdropOptions,
): Promise<MilkdropSession> {
  const { signal } = options;
  signal.throwIfAborted();
  const debug = options.debug === true;
  const scale = () => mountedEnvironmentOf(canvas)?.services.geometry.read().scale || 1;
  const box = canvas.measureLayout();
  const size = clampBacking(box, scale());
  const transfer = transferCanvasToWorker(canvas, size.width, size.height, { context: "webgl2" });
  const displayPaced = transfer.displayPaced;
  const worker = new Worker(new URL("./milkdrop/internal/milkdrop-worker.ts", import.meta.url), {
    type: "module",
  });
  const post = (message: MilkdropInMessage, transferables: Transferable[] = []) => {
    if (!disposed) worker.postMessage(message, transferables);
  };

  const loadedListeners = new Set<(index: number) => void>();
  const failedListeners = new Set<(index: number, reason: string) => void>();
  const errorListeners = new Set<(error: Error) => void>();
  let presets: readonly MilkdropPreset[] = [];
  let started = false;
  let disposed = false;
  const isDisposed = (): boolean => disposed;
  let suspended = false;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;

  // Audio waiting for the next frame callback (display-paced only).
  let queued = new Uint8Array(0);
  const queue = (pcm: Uint8Array<ArrayBuffer>) => {
    if (!queued.length) {
      queued = pcm;
      return;
    }
    // Keep the newest MAX_QUEUED samples of what waits and what came.
    const joined = new Uint8Array(queued.length + pcm.length);
    joined.set(queued);
    joined.set(pcm, queued.length);
    queued = joined.length > MAX_QUEUED ? joined.slice(joined.length - MAX_QUEUED) : joined;
  };
  const sendFrame = (pcm: Uint8Array<ArrayBuffer>) => {
    post({ type: "frame", pcm }, [pcm.buffer]);
  };
  onCanvasWorkerFrameDue(canvas, () => {
    // Suspended or not: a callback means the canvas IS presented (a taskbar
    // preview of a minimized window, say), and the frame it cues is what
    // commits, which is what brings the next callback. Dropping it would
    // freeze the canvas for good. Display-paced, the missing callback is
    // the pause (.claude/rules/workers.md).
    if (disposed || !started || !displayPaced) return;
    const pcm = queued;
    queued = new Uint8Array(0);
    sendFrame(pcm);
  });

  let readyResolve!: () => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  // A rejection nobody awaits yet (dispose after start) is not an error.
  ready.catch(() => {});
  let quitResolve: (() => void) | undefined;
  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> =>
    (disposal ??= (async () => {
      clearTimeout(stallTimer);
      signal.removeEventListener("abort", abort);
      readyReject(abortError(signal));
      worker.postMessage({ type: "quit" } satisfies MilkdropInMessage);
      disposed = true;
      loadedListeners.clear();
      failedListeners.clear();
      errorListeners.clear();
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, QUIT_GRACE_MS);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
      });
      worker.terminate();
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });

  let fatalText: string | null = null;
  const lastFatalText = (): string | null => fatalText;
  const fail = (text: string) => {
    fatalText ??= text;
    if (!started) {
      readyReject(new MilkdropUnavailableError(text));
      void dispose();
      return;
    }
    const error = new Error(text);
    for (const fn of errorListeners) fn(error);
    void dispose();
  };

  worker.onmessage = ({ data }: MessageEvent<MilkdropOutMessage>) => {
    if (data.type === "quit-done") return quitResolve?.();
    if (disposed) return;
    switch (data.type) {
      case "progress":
        if (started) break;
        armStall();
        options.onProgress?.({ loaded: data.loaded, total: data.total });
        break;
      case "ready":
        clearTimeout(stallTimer);
        presets = data.presets.map((preset) => ({ name: preset.name, folder: preset.folder }));
        started = true;
        readyResolve();
        break;
      case "frame":
        commitCanvasWorkerFrame(canvas);
        break;
      case "preset-loaded":
        for (const fn of loadedListeners) fn(data.index);
        break;
      case "preset-failed":
        for (const fn of failedListeners) fn(data.index, data.reason);
        break;
      case "fatal":
        fail(data.text);
        break;
      case "log":
        if (debug) console.debug("[milkdrop]", data.text);
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    if (!disposed) fail(event.message || "the MilkDrop worker failed");
  };
  // Loading fails when it STOPS moving, not when it is slow: every progress
  // message re-arms the timer.
  const stallMs = options.stallTimeoutMs ?? STALL_TIMEOUT_MS;
  function armStall(): void {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      if (!started)
        fail(
          `MilkDrop stopped loading (no progress for ${String(Math.round(stallMs / 1000))} seconds)`,
        );
    }, stallMs);
  }
  armStall();

  const boot: MilkdropBootMessage = {
    type: "boot",
    moduleUrl: new URL("../../vendor/projectm/projectm.mjs", import.meta.url).href,
    packUrl: new URL("../../vendor/projectm/cream-of-the-crop.pack", import.meta.url).href,
    width: size.width,
    height: size.height,
    displayPaced,
    debug,
  };
  try {
    postCanvasToWorker(worker, transfer, boot);
    await ready;
    signal.throwIfAborted();
    // It failed between "ready" and here: nobody could hear onError yet.
    if (isDisposed())
      throw new MilkdropUnavailableError(lastFatalText() ?? "MilkDrop stopped while starting");
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    get presets() {
      return presets;
    },
    load(index, transition) {
      post({ type: "load", index, smooth: transition === "soft" });
    },
    pushAudio(wave, dtSeconds) {
      if (disposed || suspended) return;
      const rate = audioSampleRate() || FALLBACK_SAMPLE_RATE;
      const count = freshSampleCount(dtSeconds, rate, wave?.length ?? SILENT_WINDOW);
      // A copy: the analyser may hand out a buffer it reuses, and the copy
      // is transferred.
      const pcm = wave ? wave.slice(wave.length - count) : new Uint8Array(count).fill(128);
      if (displayPaced) queue(pcm);
      else if (pcm.length) sendFrame(pcm);
    },
    resize(cssWidth, cssHeight) {
      const backing = clampBacking({ width: cssWidth, height: cssHeight }, scale());
      post({ type: "resize", width: backing.width, height: backing.height });
    },
    suspend(on) {
      if (disposed || on === suspended) return;
      suspended = on;
      if (on) queued = new Uint8Array(0);
      post({ type: "suspend", on });
    },
    onPresetLoaded: (fn) => void loadedListeners.add(fn),
    onPresetFailed: (fn) => void failedListeners.add(fn),
    onError: (fn) => void errorListeners.add(fn),
    dispose,
  };
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (signal.aborted && reason instanceof Error && reason.name === "AbortError") return reason;
  return new DOMException("The MilkDrop session was closed", "AbortError");
}
