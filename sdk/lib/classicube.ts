// A ClassiCube session on a retained Canvas: the vendored web client runs in
// its own worker, renders WebGL into the transferred canvas, and keeps its
// worlds and options as ordinary files in its data folder (seeded
// into the worker at boot, written back as the client saves). The same
// session runs on every renderer and host; EngineSurface("classicube") is its
// one user.
import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { postCanvasToWorker } from "./engine-worker.ts";
import { bindLegacyWorkerInput } from "./legacy-worker-input.ts";
import { ensureVfsDir, readVfsTree } from "./wasm-fs.ts";
import * as vfs from "../system/files.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import { readIdbfsLegacyStore } from "../platform/vendors/idbfs-legacy-store.ts";
import type {
  ClassicubeCommand,
  ClassicubeEvent,
  StoredRecord,
} from "./classicube/internal/protocol.ts";

/** Where ClassiCube's saves live: its data folder (asked at call time). */
function saveDir(): string {
  return vfs.appDataFolder("classicube");
}
/** ClassiCube's own root for everything it saves. */
const CLIENT_ROOT = "/classicube/";

/** A running ClassiCube. */
export interface ClassicubeSession {
  /** Stops the client; resolves once its last saves are written. */
  dispose(): Promise<void>;
}

/** What a ClassiCube launch needs besides its canvas. */
export interface ClassicubeLaunch {
  /** Ends the session before it is disposed. */
  readonly signal: AbortSignal;
  /** Loading progress ("Downloading textures.. (1/2)"). */
  readonly onStatus?: (text: string) => void;
  /** The client's window title changed. */
  readonly onTitle?: (title: string) => void;
  /** The client stopped by itself or failed after starting. */
  readonly onFailure: (message: string) => void;
}

/** Where a file the client saves under `/classicube/...` lives on the desktop. */
export function classicubeSavePath(key: string): string | null {
  if (!key.startsWith(CLIENT_ROOT)) return null;
  const rest = key.slice(CLIENT_ROOT.length).split("/").filter(Boolean);
  if (!rest.length || rest.some((part) => part === "." || part === "..")) return null;
  return `${saveDir()}/${rest.join("/")}`;
}

/** An http(s) address, the only kind the client may open. */
export function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const LEGACY_IMPORTED = "yore.classicube.legacyImported";

/** Copies what the page-hosted client kept in IndexedDB into the save folder,
 *  once. */
async function importLegacySaves(): Promise<{ path: string; bytes: Uint8Array }[]> {
  if (readLocalStorage(LEGACY_IMPORTED)) return [];
  const files: { path: string; bytes: Uint8Array }[] = [];
  try {
    for (const file of await readIdbfsLegacyStore("/classicube")) {
      const path = classicubeSavePath(file.key);
      if (!path) continue;
      await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
      await vfs.writeBlob(path, file.contents);
      files.push({ path: path.slice(saveDir().length + 1), bytes: file.contents });
    }
  } catch (error) {
    console.warn("[classicube] could not import saves from IndexedDB", error);
    return files;
  }
  writeLocalStorage(LEGACY_IMPORTED, "1");
  return files;
}

/** Starts ClassiCube in `canvas`; resolves once it has finished loading. */
export async function startClassicube(
  canvas: Canvas,
  launch: ClassicubeLaunch,
): Promise<ClassicubeSession> {
  const { signal } = launch;
  signal.throwIfAborted();
  const saved = await readVfsTree(saveDir(), { ensure: true });
  if (!saved.length) saved.push(...(await importLegacySaves()));
  signal.throwIfAborted();
  const records: [string, StoredRecord][] = saved.map((file) => [
    CLIENT_ROOT + file.path,
    { timestamp: Date.now(), mode: 33206, contents: file.bytes },
  ]);
  const box = canvas.measureLayout();
  const width = Math.max(320, Math.round(box.width));
  const height = Math.max(240, Math.round(box.height));
  const transfer = transferCanvasToWorker(canvas, width, height, { context: "webgl" });
  const worker = new Worker(new URL("./classicube/internal/classicube-worker.ts", import.meta.url));
  const post = (message: ClassicubeCommand) => {
    worker.postMessage(message);
  };
  const base = new URL("../../", import.meta.url).href;

  // Saves are written in the order the client made them.
  let writes = Promise.resolve();
  const store = (key: string, record: StoredRecord | null) => {
    const path = classicubeSavePath(key);
    if (!path) return;
    writes = writes.then(async () => {
      try {
        if (record?.contents) {
          await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
          await vfs.writeBlob(path, record.contents);
        } else if (!record) await vfs.remove(path);
      } catch (error) {
        console.warn("[classicube] could not save", path, error);
      }
    });
  };

  let disposed = false;
  const stopInput = bindLegacyWorkerInput(canvas, worker, {
    release: "capture",
    wheelDeltaMode: true,
  });
  canvas.onResize((sample) => {
    if (!disposed && sample.id === canvas.id)
      post({
        type: "resize",
        width: Math.round(sample.width),
        height: Math.round(sample.height),
      });
  });
  canvas.onPointerLockChange((locked) => {
    if (!disposed) post({ type: "pointer-lock", locked });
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
      readyReject(new Error("ClassiCube session closed"));
      stopInput();
      if (canvas.lifecycle === "mounted" && canvas.isPointerLocked()) canvas.exitPointerLock();
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 300);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
        post({ type: "quit" });
      });
      worker.terminate();
      await writes;
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  const fail = (text: string) => {
    readyReject(new Error(text));
    launch.onFailure(text);
    void dispose();
  };

  worker.onmessage = ({ data }: MessageEvent<ClassicubeEvent>) => {
    if (data.type === "quit-done") return quitResolve?.();
    if (data.type === "store") {
      store(data.key, data.record);
      return;
    }
    if (disposed) return;
    switch (data.type) {
      case "frame":
        commitCanvasWorkerFrame(canvas);
        break;
      case "status":
        if (data.text) launch.onStatus?.(data.text);
        else readyResolve();
        break;
      case "request": {
        const request = data.request;
        if (request.type === "pointer-lock") {
          if (request.locked) canvas.requestPointerLock();
          else canvas.exitPointerLock();
        } else if (request.type === "dialog")
          void import("../system/dialog.ts").then(({ alertDialog }) =>
            alertDialog(request.message, { title: request.title || "ClassiCube" }),
          );
        else if (request.type === "open-url" && isWebLink(request.url))
          // Only web links: a server or chat message chooses this URL, so it
          // must never reach the desktop's own app schemes.
          void import("../system/urls.ts").then(({ dispatchUrl, fromExternalLink }) => {
            // The desktop's own web-link form wraps an internal URL; refuse it
            // too, so what opens is the web page and nothing else.
            if (!fromExternalLink(request.url)) void dispatchUrl(request.url);
          });
        else if (request.type === "title") launch.onTitle?.(request.title);
        break;
      }
      case "fatal":
        fail(data.text);
        break;
      case "log":
        console.log("[classicube]", data.text);
        break;
      case "err":
        console.warn("[classicube]", data.text);
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    fail(event.message);
  };
  const timer = setTimeout(() => {
    readyReject(new Error("ClassiCube did not finish loading within 60 seconds"));
  }, 60_000);
  try {
    postCanvasToWorker(worker, transfer, {
      type: "boot",
      base,
      displayPaced: transfer.displayPaced,
      records,
    });
    await ready;
    signal.throwIfAborted();
    canvas.focus();
    return { dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
