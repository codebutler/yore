import type { DoomEvent, DoomCommand } from "./doom/internal/protocol.ts";
// A DOOM session on a retained Canvas: the engine runs in its own worker
// (its game loop on that worker's pthreads), draws into the transferred
// canvas, plays PCM, keeps saves in /Home/Library/DOOM, and reaches the
// network only through the socket factory its caller supplies. The same
// session backs the DOOM app and EngineSurface("doom") on every renderer.
import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { createPcmStream, postCanvasToWorker } from "./engine-worker.ts";
import { bindLegacyWorkerInput } from "./legacy-worker-input.ts";
import { createSab, createServicer } from "../system/kernel/futex.ts";
import { ensureVfsDir, vfsSyncBacking } from "./wasm-fs.ts";
import * as vfs from "../system/files.ts";
import { serveWorkerWebSockets, type WorkerSocket } from "./worker-websocket.ts";
import { selectWads, type WadFile } from "./doom/internal/wads.ts";

export type { WadFile };

/** A running DOOM. */
export interface DoomSession {
  /** Stops the engine and releases its worker, audio and mounts. */
  dispose(): Promise<void>;
}

/** What a DOOM launch needs besides its canvas. */
export interface DoomLaunch {
  /** Extra chocolate-doom arguments (`-server`, `-skill 2`, …). */
  readonly arguments?: readonly string[];
  /** IWADs and PWADs to use in place of the shareware IWAD. */
  readonly files?: readonly WadFile[];
  /** Opens the engine's WebSockets (netplay). Without it the engine has none. */
  readonly socket?: (url: string, protocols?: string | string[]) => WorkerSocket;
  /** Ends the session before it is disposed. */
  readonly signal: AbortSignal;
  /** The engine stopped by itself or failed after starting. */
  readonly onFailure: (message: string) => void;
}

/** Starts DOOM in `canvas`; resolves once its first frame is drawn. */
export async function startDoom(canvas: Canvas, launch: DoomLaunch): Promise<DoomSession> {
  const { signal, onFailure } = launch;
  const extraArgs = launch.arguments ?? [];
  const files = launch.files ?? [];
  signal.throwIfAborted();
  const base = new URL("../../", import.meta.url).href;
  const response = await fetch(new URL("vendor/doom/doom1.wad", base), { signal });
  if (!response.ok) throw new Error(`DOOM WAD: ${String(response.status)}`);
  const content = selectWads(new Uint8Array(await response.arrayBuffer()), files);
  signal.throwIfAborted();
  await ensureVfsDir("/Home/Library/DOOM");
  signal.throwIfAborted();
  const transfer = transferCanvasToWorker(canvas, 640, 480);
  const worker = new Worker(new URL("./doom/internal/doom-worker.ts", import.meta.url));
  const post = (message: DoomCommand) => {
    worker.postMessage(message);
  };
  const pcm = createPcmStream();
  const sab = createSab();
  const backing = vfsSyncBacking(vfs, "/Home/Library/DOOM");
  const servicer = createServicer(sab, backing);
  const watch = vfs.watch("/Home/Library/DOOM", (event) => {
    if (event.path) backing.invalidatePath(event.path);
  });
  const channel = new MessageChannel();
  const stopSockets = serveWorkerWebSockets(
    channel.port1,
    launch.socket ??
      (() => {
        throw new Error("DOOM has no network here");
      }),
  );
  const stopInput = bindLegacyWorkerInput(canvas, worker, {
    release: "capture",
    wheelDeltaMode: true,
  });
  let disposed = false;
  let timer: ReturnType<typeof setTimeout>;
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
      readyReject(new Error("DOOM session closed"));
      stopInput();
      stopSockets();
      watch.cancel();
      pcm.close();
      // Ask the owner to stop its nested pthreads before terminating it.
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 300);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
        post({ type: "quit" });
      });
      worker.terminate();
    })());
  const abort = () => {
    void dispose();
  };
  signal.addEventListener("abort", abort, { once: true });
  worker.onmessage = ({ data }: MessageEvent<DoomEvent>) => {
    if (data.type === "quit-done") {
      quitResolve?.();
      return;
    }
    if (data.type === "go") {
      void servicer.service();
      return;
    }
    if (disposed) return;
    switch (data.type) {
      case "ready":
        clearTimeout(timer);
        readyResolve();
        break;
      case "frame":
        commitCanvasWorkerFrame(canvas);
        break;
      case "audio":
        pcm.play(data.sampleRate, data.channels);
        break;
      case "fatal":
        readyReject(new Error(data.text));
        onFailure(data.text);
        void dispose();
        break;
      case "exit": {
        const text = `DOOM exited (${String(data.code)})`;
        readyReject(new Error(text));
        onFailure(text);
        void dispose();
        break;
      }
      case "log":
        console.log("[doom]", data.text);
        break;
      case "err":
        console.warn("[doom]", data.text);
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    readyReject(new Error(event.message));
    onFailure(event.message);
    void dispose();
  };
  timer = setTimeout(() => {
    readyReject(new Error("DOOM did not produce a frame within 60 seconds"));
  }, 60_000);
  try {
    postCanvasToWorker(
      worker,
      transfer,
      {
        type: "boot",
        base,
        sab,
        sockets: channel.port2,
        displayPaced: transfer.displayPaced,
        files: content.files,
        arguments: [...content.arguments, ...extraArgs],
      },
      [channel.port2],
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
