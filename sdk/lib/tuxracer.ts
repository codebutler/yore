import type { TuxracerReply, TuxracerRequest } from "./tuxracer/internal/protocol.ts";
// A Tux Racer session on a retained Canvas: the vendored game runs in its own
// module worker, renders WebGL2 into the transferred canvas and draws its HUD
// into a second, transparent canvas over it; its sounds play on the desktop's
// audio. The same session runs on every renderer and host;
// EngineSurface("tuxracer") is its one user.
import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { environmentOf } from "../gui/environment.ts";
import { postCanvasToWorker } from "./engine-worker.ts";
import { bindLegacyWorkerInput } from "./legacy-worker-input.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { createAudioMedia, type AudioMedia } from "../platform/media.ts";
import { primeAudioForGesture } from "../platform/audio.ts";
import type {
  TuxracerAudioReply,
  TuxracerAudioRequest,
} from "../platform/vendors/tuxracer-worker-host.ts";

// localStorage["yore.tuxracer.audioDebug"]="1" traces every sound request;
// "yore.tuxracer.debug" traces the worker: frames drawn and committed, HUD
// frames, and errors inside the game's frame callbacks.
const dbg = (...args: unknown[]) => {
  if (readLocalStorage("yore.tuxracer.audioDebug") === "1")
    console.debug("[tuxracer-audio]", ...args);
};
const workerDebug = () => readLocalStorage("yore.tuxracer.debug") === "1";

/** A running Tux Racer. */
export interface TuxracerSession {
  dispose(): Promise<void>;
}

/** What a Tux Racer launch needs besides its canvases. */
export interface TuxracerLaunch {
  /** Ends the session before it is disposed. */
  readonly signal: AbortSignal;
  /** The game stopped by itself or failed after starting. */
  readonly onFailure: (message: string) => void;
}

/** Starts Tux Racer in `canvas`, its HUD in `hud` (a transparent canvas laid
 *  over it); resolves once the first course is running. */
export async function startTuxracer(
  canvas: Canvas,
  hud: Canvas,
  launch: TuxracerLaunch,
): Promise<TuxracerSession> {
  const { signal } = launch;
  signal.throwIfAborted();
  const box = canvas.measureLayout();
  const width = Math.max(320, Math.round(box.width));
  const height = Math.max(240, Math.round(box.height));
  const scale = environmentOf(canvas).services.geometry.read().scale || 1;
  const backing = (size: number) => Math.round(size * scale);
  const transfer = transferCanvasToWorker(canvas, backing(width), backing(height), {
    context: "webgl2",
  });
  const hudTransfer = transferCanvasToWorker(hud, backing(width), backing(height));
  const worker = new Worker(new URL("./tuxracer/internal/tuxracer-worker.ts", import.meta.url), {
    type: "module",
  });
  const base = new URL("../../", import.meta.url).href;

  // Sounds: one desktop media transport per worker audio element. Sources are
  // site paths, which every host's media realization reads.
  const media = new Map<number, AudioMedia>();
  // An element may set its volume before its source.
  const volumes = new Map<number, number>();
  const reply = (value: TuxracerAudioReply) => {
    if (!disposed) worker.postMessage({ type: "audio", reply: value } satisfies TuxracerRequest);
  };
  const audio = (request: TuxracerAudioRequest) => {
    dbg(
      request.op,
      request.id,
      request.op === "load" ? request.url : request.op === "volume" ? request.volume : "",
    );
    if (request.op === "load") {
      if (!request.url.startsWith(base)) {
        reply({ id: request.id, error: "not a site file" });
        return;
      }
      // The desktop audio-media session tracks decoder retirement and cleanup errors.
      void media.get(request.id)?.dispose();
      const sound = createAudioMedia();
      media.set(request.id, sound);
      sound.volume = volumes.get(request.id) ?? 1;
      sound.onLoadedMetadata(() => {
        dbg("loaded", request.id, sound.duration);
        reply({ id: request.id, duration: sound.duration });
      });
      sound.onError((error) => {
        dbg("failed", request.id, error);
        reply({ id: request.id, error: String(error) });
      });
      sound.source(request.url.slice(base.length));
    } else if (request.op === "play") {
      const sound = media.get(request.id);
      if (!sound) return;
      sound.seek(request.offset);
      sound.play().catch((error: unknown) => {
        dbg("play failed", request.id, error);
      });
    } else if (request.op === "volume") {
      volumes.set(request.id, request.volume);
      const sound = media.get(request.id);
      if (sound) sound.volume = request.volume;
    } else media.get(request.id)?.pause();
  };

  let disposed = false;
  // The game's sounds start from its worker, outside any gesture: let the
  // desktop's audio play from the first press or key in the game.
  const stopInput = bindLegacyWorkerInput(canvas, worker, {
    release: "capture",
    onGesture: () => void primeAudioForGesture(),
  });
  canvas.onResize((sample) => {
    if (!disposed && sample.id === canvas.id)
      worker.postMessage({
        type: "resize",
        width: Math.round(sample.width),
        height: Math.round(sample.height),
      });
  });

  let readyResolve!: () => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let quitResolve: (() => void) | undefined;
  let disposal: Promise<void> | undefined;
  const dispose = (): Promise<void> =>
    (disposal ??= (async () => {
      disposed = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      readyReject(new Error("Tux Racer session closed"));
      stopInput();
      for (const sound of media.values()) void sound.dispose();
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 300);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
        worker.postMessage({ type: "quit" } satisfies TuxracerRequest);
      });
      worker.terminate();
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  const fail = (text: string) => {
    readyReject(new Error(text));
    launch.onFailure(text);
    void dispose();
  };

  worker.onmessage = ({ data }: MessageEvent<TuxracerReply>) => {
    if (data.type === "quit-done") return quitResolve?.();
    if (disposed) return;
    switch (data.type) {
      case "frame":
        commitCanvasWorkerFrame(data.layer === "hud" ? hud : canvas);
        break;
      case "ready":
        readyResolve();
        break;
      case "audio":
        audio(data.request);
        break;
      case "fatal":
        fail(data.text);
        break;
      case "log":
        console.debug("[tuxracer]", data.text);
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    fail(event.message);
  };
  const timer = setTimeout(() => {
    readyReject(new Error("Tux Racer did not finish loading within 60 seconds"));
  }, 60_000);
  try {
    postCanvasToWorker(
      worker,
      transfer,
      {
        type: "boot",
        base,
        width,
        height,
        scale,
        displayPaced: transfer.displayPaced,
        debug: workerDebug(),
      },
      [],
      { hud: hudTransfer },
    );
    await ready;
    signal.throwIfAborted();
    canvas.focus();
    return { dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
