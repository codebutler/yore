// A Tux Racer session on a retained Canvas: the vendored game runs in its own
// module worker, renders WebGL2 into the transferred canvas and draws its HUD
// into a second, transparent canvas over it; its sounds play on the desktop's
// audio graph. The same session runs on every renderer and host;
// EngineSurface("tuxracer") is its one user.
import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { environmentOf } from "../gui/environment.ts";
import { postCanvasToWorker } from "./engine-worker.ts";
import { bindLegacyWorkerInput } from "./legacy-worker-input.ts";
import { readLocalStorage } from "../platform/storage.ts";
import { decodeEncodedSound, type EncodedSound, type SoundPlayback } from "../platform/audio.ts";
import type {
  TuxracerAudioReply,
  TuxracerAudioRequest,
} from "../platform/vendors/tuxracer-worker-host.ts";

// localStorage["yore.tuxracer.audioDebug"]="1" traces every sound request.
const dbg = (...args: unknown[]) => {
  if (readLocalStorage("yore.tuxracer.audioDebug") === "1")
    console.debug("[tuxracer-audio]", ...args);
};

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

  // Sounds: each decoded once by URL, each element's playback its own.
  const decoded = new Map<string, Promise<EncodedSound>>();
  const sounds = new Map<number, Promise<EncodedSound>>();
  const playing = new Map<number, SoundPlayback>();
  const stopSound = (id: number) => {
    playing.get(id)?.stop();
    playing.delete(id);
  };
  const audio = (request: TuxracerAudioRequest) => {
    dbg(request.op, request.id, request.op === "load" ? request.url : "");
    if (request.op === "load") {
      let sound = decoded.get(request.url);
      if (!sound) {
        sound = (async () => {
          const response = await fetch(request.url);
          if (!response.ok) throw new Error(`${response.status}`);
          return decodeEncodedSound(new Uint8Array(await response.arrayBuffer()));
        })();
        decoded.set(request.url, sound);
      }
      sounds.set(request.id, sound);
      const reply = (value: TuxracerAudioReply) => {
        if (!disposed) worker.postMessage({ type: "audio", reply: value });
      };
      sound.then(
        (value) => {
          dbg("loaded", request.id, value.duration);
          reply({ id: request.id, duration: value.duration });
        },
        (error: unknown) => {
          dbg("failed", request.id, error);
          reply({ id: request.id, error: String(error) });
        },
      );
    } else if (request.op === "play") {
      stopSound(request.id);
      void sounds.get(request.id)?.then((sound) => {
        if (disposed) return;
        stopSound(request.id);
        playing.set(request.id, sound.play({ offset: request.offset, volume: request.volume }));
      });
    } else stopSound(request.id);
  };

  let disposed = false;
  const stopInput = bindLegacyWorkerInput(canvas, worker, { release: "capture" });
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
      for (const id of playing.keys()) stopSound(id);
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 300);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
        worker.postMessage({ type: "quit" });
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

  worker.onmessage = ({ data }) => {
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
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    fail(event.message);
  };
  const timer = setTimeout(
    () => readyReject(new Error("Tux Racer did not finish loading within 60 seconds")),
    60_000,
  );
  try {
    postCanvasToWorker(
      worker,
      transfer,
      { type: "boot", base, width, height, scale, displayPaced: transfer.displayPaced },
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
