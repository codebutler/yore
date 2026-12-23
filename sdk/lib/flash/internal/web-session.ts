import type { FlashEvent, FlashCommand } from "./flash/internal/protocol.ts";
// A Flash movie session on a retained Canvas: the vendored Ruffle core runs in
// its own worker and renders WebGL into the transferred canvas; its sound
// arrives as PCM; its SharedObjects (a movie's saved data) are kept in
// shared-objects.json in Flash's data folder. The same session runs on every
// renderer and host; the Flash app's player is its user.
import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { environmentOf } from "../gui/environment.ts";
import { createPcmStream, postCanvasToWorker } from "./engine-worker.ts";
import { bindLegacyWorkerInput } from "./legacy-worker-input.ts";
import { ensureVfsDir } from "./wasm-fs.ts";
import * as vfs from "../system/files.ts";
import {
  readLocalStorage,
  readLocalStoragePrefix,
  writeLocalStorage,
} from "../platform/storage.ts";
import { primeAudioForGesture } from "../platform/audio.ts";
import type { RuffleEvent } from "../platform/vendors/ruffle-worker-host.ts";

/** Flash's data folder (asked at call time). */
function storeDir(): string {
  return vfs.appDataFolder("flash");
}
/** The file holding every movie's SharedObjects. */
function storePath(): string {
  return `${storeDir()}/shared-objects.json`;
}

/** A playing movie. */
export interface FlashSession {
  play(): void;
  pause(): void;
  /** Starts the movie over. */
  rewind(): void;
  /** Stops the player; resolves once its saved data is written. */
  dispose(): Promise<void>;
}

/** What a Flash launch needs besides its canvas. */
export interface FlashLaunch {
  /** The movie: a `.swf` file's bytes. */
  readonly swf: Uint8Array;
  readonly name: string;
  readonly signal: AbortSignal;
  /** The player failed after the movie started. */
  readonly onFailure: (message: string) => void;
}

/** A SharedObject Ruffle kept in localStorage: base64 of a .sol file, whose
 *  bytes start 00 BF. */
export function isSharedObjectValue(value: string): boolean {
  return value.startsWith("AL8");
}

const LEGACY_IMPORTED = "yore.flash.legacyImported";

async function readStore(): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  try {
    const text = await (await vfs.readBlob(storePath())).text();
    for (const [key, value] of Object.entries(JSON.parse(text) as Record<string, unknown>))
      if (typeof value === "string") entries.set(key, value);
  } catch {
    // No saved data yet.
  }
  if (!readLocalStorage(LEGACY_IMPORTED)) {
    // The page-hosted player kept them in the page's own localStorage.
    for (const [key, value] of Object.entries(readLocalStoragePrefix("")))
      if (!key.startsWith("yore.") && isSharedObjectValue(value) && !entries.has(key))
        entries.set(key, value);
    writeLocalStorage(LEGACY_IMPORTED, "1");
  }
  return entries;
}

/** Starts the movie in `canvas`; resolves once it is playing. */
export async function startFlash(canvas: Canvas, launch: FlashLaunch): Promise<FlashSession> {
  const { signal } = launch;
  signal.throwIfAborted();
  const storage = await readStore();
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
  const worker = new Worker(new URL("./flash/internal/flash-worker.ts", import.meta.url), {
    type: "module",
  });
  const post = (message: FlashCommand) => {
    worker.postMessage(message);
  };
  const base = new URL("../../", import.meta.url).href;

  // SharedObjects are written together, a moment after the movie stops
  // changing them.
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let writes = Promise.resolve();
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    const snapshot = JSON.stringify(Object.fromEntries(storage));
    writes = writes.then(async () => {
      try {
        await ensureVfsDir(storeDir());
        await vfs.writeBlob(storePath(), new TextEncoder().encode(snapshot));
      } catch (error) {
        console.warn("[flash] could not save SharedObjects", error);
      }
    });
  };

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
      if (saveTimer) save();
      await writes;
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
    else {
      if (event.value === null) storage.delete(event.key);
      else storage.set(event.key, event.value);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 1000);
    }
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
      storage: [...storage],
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
