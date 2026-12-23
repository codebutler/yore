// A MilkDrop session on WebAssembly: projectM (vendored, WebGL2) runs in its
// own module worker on the transferred canvas, with the Cream of the Crop
// preset pack, and draws one frame per display frame from the PCM the program
// hands it. The same session runs on every renderer.
import type { Canvas } from "../../../gui/toolkit.ts";
import {
  commitCanvasWorkerFrame,
  onCanvasWorkerFrameDue,
  transferCanvasToWorker,
} from "../../../gui/canvas-surface.ts";
import { mountedEnvironmentOf } from "../../../gui/environment.ts";
import { postCanvasToWorker } from "../../engine-worker.ts";
import { audioSampleRate } from "../../../platform/audio.ts";
import {
  clampBacking,
  freshSamples,
  type MilkdropBootMessage,
  type MilkdropInMessage,
  type MilkdropOutMessage,
} from "../protocol.ts";
import {
  abortError,
  MilkdropUnavailableError,
  type MilkdropEngine,
  type MilkdropOptions,
  type MilkdropPreset,
  type MilkdropSession,
} from "./engine.ts";

/** Before the desktop's audio is up there is no sample rate; assume this. */
const FALLBACK_SAMPLE_RATE = 48000;
/** Samples kept for the worker between two frames at most. */
const MAX_QUEUED = 8192;
const STALL_TIMEOUT_MS = 30_000;
const QUIT_GRACE_MS = 300;

async function start(canvas: Canvas, options: MilkdropOptions): Promise<MilkdropSession> {
  const { signal } = options;
  signal.throwIfAborted();
  const debug = options.debug === true;
  const scale = () => mountedEnvironmentOf(canvas)?.services.geometry.read().scale || 1;
  const box = canvas.measureLayout();
  const size = clampBacking(box, scale());
  const transfer = transferCanvasToWorker(canvas, size.width, size.height, { context: "webgl2" });
  const displayPaced = transfer.displayPaced;
  const worker = new Worker(new URL("./milkdrop-worker.ts", import.meta.url), {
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
    moduleUrl: new URL("../../../../vendor/projectm/projectm.mjs", import.meta.url).href,
    packUrl: new URL("../../../../vendor/projectm/cream-of-the-crop.pack", import.meta.url).href,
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
      const pcm = freshSamples(wave, dtSeconds, rate);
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

export const webMilkdrop: MilkdropEngine = { start };
