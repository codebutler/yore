// A PumpkinOS session on a retained Canvas: runs PumpkinOS compiled to
// WebAssembly inside an ES module worker (with nested Emscripten pthreads),
// mounts `/vfs/app_storage` and `/vfs/app_card` onto `appDataFolder("pumpkin")`
// via SyncVfsClient + VFSFS, plays PCM, and supports live `.prc`/`.pdb`
// deployment through `_pumpkin_send_deploy`.

import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { createPcmStream, postCanvasToWorker } from "./engine-worker.ts";
import { bindLegacyWorkerInput } from "./legacy-worker-input.ts";
import { createSab, createServicer } from "../system/kernel/futex.ts";
import { ensureVfsDir, vfsSyncBacking } from "./wasm-fs.ts";
import * as vfs from "../system/files.ts";
import {
  PUMPKIN_DIMENSIONS,
  PUMPKIN_SYSTEM_VERSION,
  STARTER_APP_FILES,
  SYSTEM_PRC_FILES,
  type PumpkinMode,
} from "./pumpkin/internal/config.ts";
import type { PumpkinCommand, PumpkinEvent, PumpkinFile } from "./pumpkin/internal/protocol.ts";

export { PUMPKIN_DIMENSIONS, type PumpkinMode, type PumpkinFile };

/** A running PumpkinOS session. */
export interface PumpkinSession {
  /** Deploy a `.prc` or `.pdb` into the live PumpkinOS instance. */
  installFile(file: PumpkinFile): void;
  /** Stops PumpkinOS and releases its worker, audio, and VFS mounts. */
  dispose(): Promise<void>;
}

/** Options for launching a PumpkinOS session. */
export interface PumpkinLaunch {
  readonly mode: PumpkinMode;
  readonly initialFiles?: readonly PumpkinFile[];
  readonly signal: AbortSignal;
  readonly onDeployed?: (name: string) => void;
  readonly onFailure: (message: string) => void;
}

const SYSTEM_MARKER = ".system-version";
const STARTER_MARKER = ".starter-apps-seeded";

async function readMarker(path: string): Promise<string | null> {
  try {
    const blob = await vfs.readBlob(path);
    return (await blob.text()).trim();
  } catch {
    return null;
  }
}

async function fetchPrcSet(
  base: string,
  subdir: string,
  names: readonly string[],
  signal: AbortSignal,
): Promise<PumpkinFile[]> {
  return Promise.all(
    names.map(async (name) => {
      const url = new URL(`vendor/pumpkin/prcs/${subdir}/${encodeURIComponent(name)}`, base);
      const response = await fetch(url, { signal });
      if (!response.ok) {
        throw new Error(`PumpkinOS PRC ${name}: ${String(response.status)}`);
      }
      return { name, bytes: new Uint8Array(await response.arrayBuffer()) };
    }),
  );
}

/** Starts PumpkinOS in `canvas`; resolves once its first frame paints. */
export async function startPumpkin(canvas: Canvas, launch: PumpkinLaunch): Promise<PumpkinSession> {
  const { signal, onFailure, onDeployed } = launch;
  signal.throwIfAborted();

  const dataDir = vfs.appDataFolder("pumpkin");
  await ensureVfsDir(dataDir);
  await Promise.all([ensureVfsDir(`${dataDir}/app_storage`), ensureVfsDir(`${dataDir}/app_card`)]);
  signal.throwIfAborted();

  const base = new URL("../../", import.meta.url).href;
  const sysVersionPath = `${dataDir}/${SYSTEM_MARKER}`;
  const starterMarkerPath = `${dataDir}/${STARTER_MARKER}`;
  const [currentSysVersion, starterSeeded] = await Promise.all([
    readMarker(sysVersionPath),
    readMarker(starterMarkerPath),
  ]);
  signal.throwIfAborted();

  const needsSystemSeed = currentSysVersion !== PUMPKIN_SYSTEM_VERSION;
  const needsStarterSeed = starterSeeded === null;

  const [systemFiles, starterFiles] = await Promise.all([
    needsSystemSeed ? fetchPrcSet(base, "system", SYSTEM_PRC_FILES, signal) : Promise.resolve([]),
    needsStarterSeed ? fetchPrcSet(base, "apps", STARTER_APP_FILES, signal) : Promise.resolve([]),
  ]);
  signal.throwIfAborted();

  const installFiles: PumpkinFile[] = [
    ...systemFiles,
    ...starterFiles,
    ...(launch.initialFiles ?? []),
  ];

  const { width, height } = PUMPKIN_DIMENSIONS[launch.mode];
  const transfer = transferCanvasToWorker(canvas, width, height);
  const worker = new Worker(new URL("./pumpkin/internal/pumpkin-worker.ts", import.meta.url), {
    type: "module",
  });
  const post = (message: PumpkinCommand) => {
    worker.postMessage(message);
  };

  const pcm = createPcmStream();
  const sab = createSab();
  const backing = vfsSyncBacking(vfs, dataDir);
  const servicer = createServicer(sab, backing);
  const watch = vfs.watch(dataDir, (event) => {
    if (event.path) backing.invalidatePath(event.path);
  });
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
      readyReject(new Error("PumpkinOS session closed"));
      stopInput();
      watch.cancel();
      pcm.close();
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 400);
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

  worker.onmessage = ({ data }: MessageEvent<PumpkinEvent>) => {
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
      case "deployed":
        onDeployed?.(data.name);
        break;
      case "fatal":
        readyReject(new Error(data.text));
        onFailure(data.text);
        void dispose();
        break;
      case "exit": {
        const text = `PumpkinOS exited (${String(data.code)})`;
        readyReject(new Error(text));
        onFailure(text);
        void dispose();
        break;
      }
      case "log":
        console.log("[pumpkin]", data.text);
        break;
      case "err":
        console.warn("[pumpkin]", data.text);
        break;
    }
  };

  worker.onerror = (event) => {
    event.preventDefault();
    const message = event.message || "PumpkinOS worker error";
    readyReject(new Error(message));
    onFailure(message);
    void dispose();
  };

  timer = setTimeout(() => {
    readyReject(new Error("PumpkinOS did not produce a frame within 60 seconds"));
  }, 60_000);

  try {
    postCanvasToWorker(worker, transfer, {
      type: "boot",
      base,
      mode: launch.mode,
      sab,
      displayPaced: transfer.displayPaced,
      installFiles,
    });
    await ready;
    signal.throwIfAborted();
    if (needsSystemSeed) {
      await vfs.writeText(sysVersionPath, PUMPKIN_SYSTEM_VERSION).catch(() => {});
    }
    if (needsStarterSeed) {
      await vfs.writeText(starterMarkerPath, "1").catch(() => {});
    }
    canvas.focus();
    return {
      installFile(file: PumpkinFile): void {
        if (disposed) return;
        post({ type: "install", name: file.name, bytes: file.bytes });
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
