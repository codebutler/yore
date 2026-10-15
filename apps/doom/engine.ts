// App-owned DOOM session. Canvas, input, PCM, live VFS and socket transports
// are shared services; mode and content policy stay with DOOM.
import { Canvas } from "../../sdk/gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../../sdk/gui/canvas-surface.ts";
import { postCanvasToWorker } from "../../sdk/lib/engine-worker.ts";
import { bindLegacyWorkerInput } from "../../sdk/lib/legacy-worker-input.ts";
import { createPcmStream } from "../../sdk/lib/engine-worker.ts";
import { createSab, createServicer } from "../../sdk/system/kernel/futex.ts";
import { ensureVfsDir, vfsSyncBacking } from "../../sdk/lib/wasm-fs.ts";
import * as vfs from "../../sdk/system/files.ts";
import { serveWorkerWebSockets } from "../../sdk/lib/worker-websocket.ts";
import { selectWads, type WadFile } from "./wads.ts";
import { createGameSocket } from "./net.ts";

export interface DoomSession {
  dispose(): Promise<void>;
}
export async function startDoom(
  canvas: Canvas,
  extraArgs: readonly string[],
  files: readonly WadFile[],
  signal: AbortSignal,
  onFailure: (message: string) => void,
): Promise<DoomSession> {
  signal.throwIfAborted();
  const base = new URL("../../", import.meta.url).href;
  const response = await fetch(new URL("vendor/doom/doom1.wad", base), { signal });
  if (!response.ok) throw new Error(`DOOM WAD: ${response.status}`);
  const content = selectWads(new Uint8Array(await response.arrayBuffer()), files);
  signal.throwIfAborted();
  await ensureVfsDir("/Home/Library/DOOM");
  signal.throwIfAborted();
  const transfer = transferCanvasToWorker(canvas, 640, 480);
  const worker = new Worker(new URL("./doom-worker.ts", import.meta.url));
  const pcm = createPcmStream();
  const sab = createSab();
  const backing = vfsSyncBacking(vfs, "/Home/Library/DOOM");
  const servicer = createServicer(sab, backing);
  const watch = vfs.watch("/Home/Library/DOOM", (event) => {
    if (event.path) backing.invalidatePath(event.path);
  });
  const channel = new MessageChannel();
  const stopSockets = serveWorkerWebSockets(channel.port1, createGameSocket);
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
        worker.postMessage({ type: "quit" });
      });
      worker.terminate();
    })());
  const abort = () => {
    void dispose();
  };
  signal.addEventListener("abort", abort, { once: true });
  worker.onmessage = ({ data }) => {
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
        const text = `DOOM exited (${data.code})`;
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
  timer = setTimeout(
    () => readyReject(new Error("DOOM did not produce a frame within 60 seconds")),
    60_000,
  );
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
