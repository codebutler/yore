// A Flash session on WebAssembly: the vendored Ruffle core runs in its own
// worker and renders WebGL into the transferred canvas; its sound arrives as
// PCM. The same session runs on every renderer.
import type { FlashEvent, FlashCommand } from "./protocol.ts";
import type { FlashEngine, FlashLaunch, FlashSession } from "./engine.ts";
import type { Canvas } from "../../../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../../../gui/canvas-surface.ts";
import { environmentOf } from "../../../gui/environment.ts";
import { createPcmStream, postCanvasToWorker } from "../../engine-worker.ts";
import { bindLegacyWorkerInput } from "../../legacy-worker-input.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
import { primeAudioForGesture } from "../../../platform/audio.ts";
import type { RuffleEvent } from "../../../platform/vendors/ruffle-worker-host.ts";
import { keptByMovies } from "./kept.ts";

async function start(canvas: Canvas, launch: FlashLaunch): Promise<FlashSession> {
  const { signal } = launch;
  signal.throwIfAborted();
  const kept = await keptByMovies();
  signal.throwIfAborted();
  const box = canvas.measureLayout();
  const width = Math.max(160, Math.round(box.width));
  const height = Math.max(120, Math.round(box.height));
  // Movies are vectors: draw them at the display's density.
  const scale = environmentOf(canvas).services.geometry.read().scale || 1;
  const transfer = transferCanvasToWorker(
    canvas,
    Math.round(width * scale),
    Math.round(height * scale),
    { context: "webgl" },
  );
  const worker = new Worker(new URL("./flash-worker.ts", import.meta.url), {
    type: "module",
  });
  const post = (message: FlashCommand) => {
    worker.postMessage(message);
  };
  const base = new URL("../../../../", import.meta.url).href;

  let disposed = false;
  const pcm = createPcmStream();
  const stopInput = bindLegacyWorkerInput(canvas, worker, {
    release: "capture",
    wheelDeltaMode: true,
    onGesture: () => void primeAudioForGesture(),
  });
  canvas.onResize((sample) => {
    if (!disposed && sample.id === canvas.id)
      post({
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
      readyReject(new Error("Flash session closed"));
      stopInput();
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 300);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
        post({ type: "quit" });
      });
      worker.terminate();
      pcm.close();
      await kept.flush();
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  const fail = (text: string) => {
    readyReject(new Error(text));
    launch.onFailure(text);
    void dispose();
  };

  const onEvent = (event: RuffleEvent) => {
    if (event.type === "loaded") readyResolve();
    else if (event.type === "panic") fail(event.message);
    else kept.keep(event.key, event.value);
  };
  worker.onmessage = ({ data }: MessageEvent<FlashEvent>) => {
    if (data.type === "quit-done") return quitResolve?.();
    if (data.type === "event" && data.event.type === "storage") {
      onEvent(data.event);
      return;
    }
    if (disposed) return;
    switch (data.type) {
      case "frame":
        commitCanvasWorkerFrame(canvas);
        break;
      case "pcm":
        pcm.play(data.sampleRate, data.channels);
        break;
      case "event":
        onEvent(data.event);
        break;
      case "fatal":
        fail(data.text);
        break;
      case "log":
        console.debug("[flash]", data.text);
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    fail(event.message);
  };
  const timer = setTimeout(() => {
    readyReject(new Error("The movie did not start within 60 seconds"));
  }, 60_000);
  try {
    postCanvasToWorker(worker, transfer, {
      type: "boot",
      base,
      scale,
      width,
      height,
      displayPaced: transfer.displayPaced,
      storage: [...kept.entries],
      swf: launch.swf,
      name: launch.name,
      debug: readLocalStorage("yore.flash.debug") === "1",
    });
    await ready;
    signal.throwIfAborted();
    canvas.focus();
    return {
      play: () => {
        post({ type: "play" });
      },
      pause: () => {
        post({ type: "pause" });
      },
      rewind: () => {
        post({ type: "load", swf: launch.swf, name: launch.name });
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export const webFlash: FlashEngine = { start };
