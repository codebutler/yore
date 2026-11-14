import { propertyAt } from "../std/record.ts";
// A Retro console session on a retained Canvas: one libretro core (the
// RetroArch Emscripten build EmulatorJS ships) runs in its own worker and
// renders WebGL into the transferred canvas; its sound arrives as PCM; its
// battery saves are ordinary files in /Home/Library/Retro/saves. The keyboard
// drives the RetroPad with EmulatorJS's default layout. The same session runs
// on every renderer and host; the Retro app is its user.
import type { Canvas } from "../gui/toolkit.ts";
import { transferCanvasToWorker, commitCanvasWorkerFrame } from "../gui/canvas-surface.ts";
import { environmentOf } from "../gui/environment.ts";
import { createPcmStream, postCanvasToWorker } from "./engine-worker.ts";
import { ensureVfsDir, readVfsTree } from "./wasm-fs.ts";
import * as vfs from "../system/files.ts";
import { readLocalStorage, writeLocalStorage } from "../platform/storage.ts";
import { primeAudioForGesture } from "../platform/audio.ts";
import { readIdbfsLegacyStore } from "../platform/vendors/idbfs-legacy-store.ts";
import type {
  StoredRecord,
  RetroWorkerCommand,
  RetroWorkerEvent,
  ExtractorEvent,
} from "./retro/internal/protocol.ts";
import type { RetroCommand } from "../platform/vendors/retro-worker-host.ts";

const SAVE_DIR = "/Home/Library/Retro/saves";
/** Where the core keeps battery saves (retroarch.cfg's savefile_directory). */
const CORE_SAVES = "/data/saves/";

/** EmulatorJS's default player-one keyboard layout, as RetroPad indices. */
export const RETRO_KEYS: Readonly<Record<string, number>> = {
  KeyX: 0, // B
  KeyS: 1, // Y
  KeyV: 2, // Select
  Enter: 3, // Start
  ArrowUp: 4,
  ArrowDown: 5,
  ArrowLeft: 6,
  ArrowRight: 7,
  KeyZ: 8, // A
  KeyA: 9, // X
  KeyQ: 10, // L
  KeyE: 11, // R
  Tab: 12, // L2
  KeyR: 13, // R2
};

/** A running console. */
export interface RetroSession {
  pause(): void;
  resume(): void;
  reset(): void;
  saveState(slot: number): void;
  loadState(slot: number): void;
  /** Silences the console's sound (it keeps running). */
  setMuted(muted: boolean): void;
  /** Stops the console; resolves once its last saves are written. */
  dispose(): Promise<void>;
}

/** What a Retro launch needs besides its canvas. */
export interface RetroLaunch {
  /** The libretro core ("fceumm", "snes9x", …). */
  readonly core: string;
  readonly rom: Uint8Array;
  /** The ROM's file name; its battery save is named after it. */
  readonly fileName: string;
  readonly signal: AbortSignal;
  /** The console stopped by itself or failed after starting. */
  readonly onFailure: (message: string) => void;
}

/** Where a battery save the core writes under /data/saves/ lives on the
 *  desktop (RetroArch files them in a folder per core: "Gambatte/x.srm"). */
export function retroSavePath(key: string): string | null {
  if (!key.startsWith(CORE_SAVES)) return null;
  const rest = key.slice(CORE_SAVES.length).split("/").filter(Boolean);
  if (!rest.length || rest.some((part) => part === "." || part === "..")) return null;
  return `${SAVE_DIR}/${rest.join("/")}`;
}

/** The snapshot the core's IDBFS restores from: each saved file, and a
 *  directory record for every folder above it (RetroArch files saves in a
 *  folder per core, and IDBFS creates only what its records name). */
export function retroSaveRecords(
  files: readonly { path: string; bytes: Uint8Array }[],
  timestamp: number,
): [string, StoredRecord][] {
  const records: [string, StoredRecord][] = [];
  const folders = new Set<string>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = CORE_SAVES + parts.slice(0, depth).join("/");
      if (folders.has(folder)) continue;
      folders.add(folder);
      records.push([folder, { timestamp, mode: 0o40755, contents: null }]);
    }
    records.push([
      CORE_SAVES + parts.join("/"),
      { timestamp, mode: 0o100666, contents: file.bytes },
    ]);
  }
  return records;
}

const LEGACY_IMPORTED = "yore.retro.legacyImported";

/** Copies the battery saves the page-hosted EmulatorJS kept in IndexedDB into
 *  the save folder, once. */
async function importLegacySaves(): Promise<{ path: string; bytes: Uint8Array }[]> {
  if (readLocalStorage(LEGACY_IMPORTED)) return [];
  const files: { path: string; bytes: Uint8Array }[] = [];
  try {
    for (const file of await readIdbfsLegacyStore("/data/saves")) {
      const path = retroSavePath(file.key);
      if (!path) continue;
      await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
      await vfs.writeBlob(path, file.contents);
      files.push({ path: path.slice(SAVE_DIR.length + 1), bytes: file.contents });
    }
  } catch (error) {
    console.warn("[retro] could not import saves from IndexedDB", error);
    return files;
  }
  writeLocalStorage(LEGACY_IMPORTED, "1");
  return files;
}

interface UnpackedCore {
  readonly js: string;
  readonly wasm: Uint8Array;
  readonly saveExt: string;
}

// Unpacking a core's 7z archive takes about two seconds, so the two most
// recently used cores stay unpacked for the page's life: reopening a game, or
// going back and forth between two systems, skips it.
const unpacked = new Map<string, Promise<UnpackedCore>>();
const KEEP_UNPACKED = 2;

/** The core unpacked, with a wasm of its own (it is transferred to the worker). */
async function coreFor(base: string, core: string, signal: AbortSignal): Promise<UnpackedCore> {
  const key = `${base}|${core}`;
  let pending = unpacked.get(key);
  if (pending) unpacked.delete(key);
  else {
    pending = unpackCore(base, core, new AbortController().signal);
    pending.catch(() => unpacked.delete(key));
  }
  unpacked.set(key, pending);
  for (const stale of [...unpacked.keys()].slice(0, -KEEP_UNPACKED)) unpacked.delete(stale);
  const ready = await new Promise<UnpackedCore>((resolve, reject) => {
    const abort = () => {
      // AbortSignal permits arbitrary reasons; preserve the caller's exact rejection identity.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
  });
  return { ...ready, wasm: ready.wasm.slice() };
}

/** The core's glue, wasm and save extension, unpacked from its vendored
 *  archive by EmulatorJS's own extractor. */
async function unpackCore(base: string, core: string, signal: AbortSignal): Promise<UnpackedCore> {
  const response = await fetch(
    new URL(`vendor/emulatorjs/data/cores/${core}-legacy-wasm.data`, base),
    { signal },
  );
  if (!response.ok) throw new Error(`Retro core ${core}: ${String(response.status)}`);
  const archive = new Uint8Array(await response.arrayBuffer());
  const worker = new Worker(
    new URL("../platform/vendors/emulatorjs-extract-worker.ts", import.meta.url),
    { type: "module" },
  );
  try {
    const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
      const found: Record<string, Uint8Array> = {};
      signal.addEventListener(
        "abort",
        () => {
          // AbortSignal permits arbitrary reasons; preserve the caller's exact rejection identity.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          reject(signal.reason);
        },
        { once: true },
      );
      worker.onerror = (event) => {
        reject(new Error(event.message || "core extraction failed"));
      };
      worker.onmessage = ({ data }: MessageEvent<ExtractorEvent>) => {
        if (data.t === 2) found[data.file] = new Uint8Array(data.data);
        else if (data.t === 1) resolve(found);
      };
      worker.postMessage(archive, [archive.buffer]);
    });
    const name = (suffix: string) => Object.keys(files).find((file) => file.endsWith(suffix));
    const js = name("_libretro.js");
    const wasm = name("_libretro.wasm");
    if (!js || !wasm) throw new Error(`Retro core ${core}: archive has no libretro build`);
    const info = name("core.json");
    let saveExt = "srm";
    if (info) {
      const metadata: unknown = JSON.parse(new TextDecoder().decode(files[info]));
      if (metadata === null) throw new TypeError("Retro core: null core metadata");
      const save = typeof metadata === "object" && "save" in metadata ? metadata.save : undefined;
      // Retain the extractor metadata's legacy String coercion, including unusual JSON values.
      // oxlint-disable-next-line typescript/no-base-to-string
      saveExt = String(save || "srm");
    }
    return { js: new TextDecoder().decode(files[js]), wasm: files[wasm], saveExt };
  } finally {
    worker.terminate();
  }
}

/** Starts `launch.core` on `launch.rom` in `canvas`; resolves once the game runs. */
export async function startRetro(canvas: Canvas, launch: RetroLaunch): Promise<RetroSession> {
  const { signal } = launch;
  signal.throwIfAborted();
  const base = new URL("../../", import.meta.url).href;
  const [core, saved] = await Promise.all([
    coreFor(base, launch.core, signal),
    readVfsTree(SAVE_DIR, { ensure: true }),
  ]);
  if (!saved.length) saved.push(...(await importLegacySaves()));
  signal.throwIfAborted();
  const records = retroSaveRecords(saved, Date.now());

  const box = canvas.measureLayout();
  const width = Math.max(256, Math.round(box.width));
  const height = Math.max(224, Math.round(box.height));
  // Drawn at the display's density.
  const scale = environmentOf(canvas).services.geometry.read().scale || 1;
  const transfer = transferCanvasToWorker(
    canvas,
    Math.round(width * scale),
    Math.round(height * scale),
    { context: "webgl" },
  );
  const worker = new Worker(new URL("./retro/internal/retro-worker.ts", import.meta.url), {
    type: "module",
  });

  const post = (message: Exclude<RetroWorkerCommand, { type: "boot" }>) => {
    worker.postMessage(message);
  };

  // RetroArch rewrites its battery save on every flush whether or not it
  // changed; only a change becomes a file write (and a version).
  const written = new Map<string, Uint8Array>(
    records.flatMap(([key, record]) => (record.contents ? [[key, record.contents]] : [])),
  );
  const same = (a: Uint8Array | undefined, b: Uint8Array) =>
    !!a && a.length === b.length && a.every((value, index) => value === b[index]);
  let writes = Promise.resolve();
  const store = (key: string, record: StoredRecord | null) => {
    const path = retroSavePath(key);
    if (!path) return;
    if (record?.contents) {
      if (same(written.get(key), record.contents)) return;
      written.set(key, record.contents);
    } else written.delete(key);
    writes = writes.then(async () => {
      try {
        if (record?.contents) {
          await ensureVfsDir(path.slice(0, path.lastIndexOf("/")));
          await vfs.writeBlob(path, record.contents);
        } else if (!record) await vfs.remove(path);
      } catch (error) {
        console.warn("[retro] could not save", path, error);
      }
    });
  };

  let disposed = false;
  let muted = false;
  const pcm = createPcmStream();
  const send = (command: RetroCommand) => {
    if (!disposed) post({ type: "command", command });
  };

  // Controls: the keyboard as player one's RetroPad. A held key is released
  // when the canvas loses focus, so no button stays down.
  const held = new Set<number>();
  canvas.onPointer((point) => {
    if (point.phase !== "down") return;
    primeAudioForGesture();
    canvas.focus();
  });
  canvas.onKeyStroke((key) => {
    const index = propertyAt(RETRO_KEYS, key.code);
    if (index === undefined || key.ctrl || key.meta || key.alt) return;
    if (key.kind === "down") {
      primeAudioForGesture();
      if (!key.repeat && !held.has(index)) {
        held.add(index);
        send({ cmd: "input", player: 0, index, value: 1 });
      }
    } else if (held.delete(index)) send({ cmd: "input", player: 0, index, value: 0 });
    return { type: "consume" };
  });
  canvas.onBlur(() => {
    for (const index of held) send({ cmd: "input", player: 0, index, value: 0 });
    held.clear();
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
      readyReject(new Error("Retro session closed"));
      await new Promise<void>((resolve) => {
        const deadline = setTimeout(resolve, 1000);
        quitResolve = () => {
          clearTimeout(deadline);
          resolve();
        };
        post({ type: "quit" });
      });
      worker.terminate();
      pcm.close();
      await writes;
    })());
  const abort = () => void dispose();
  signal.addEventListener("abort", abort, { once: true });
  const fail = (text: string) => {
    readyReject(new Error(text));
    launch.onFailure(text);
    void dispose();
  };

  worker.onmessage = ({ data }: MessageEvent<RetroWorkerEvent>) => {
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
      case "pcm":
        if (!muted) pcm.play(data.sampleRate, data.channels);
        break;
      case "started":
        readyResolve();
        break;
      case "fatal":
        fail(data.text);
        break;
      case "warn":
        console.warn("[retro]", data.text);
        break;
      case "log":
        console.debug("[retro]", data.text);
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    fail(event.message);
  };
  const timer = setTimeout(() => {
    readyReject(new Error("The console did not start within 60 seconds"));
  }, 60_000);
  try {
    postCanvasToWorker(
      worker,
      transfer,
      {
        type: "boot",
        base,
        scale,
        displayPaced: transfer.displayPaced,
        records,
        js: core.js,
        wasm: core.wasm,
        saveExt: core.saveExt,
        rom: launch.rom,
        fileName: launch.fileName,
        debug: readLocalStorage("yore.retro.debug") === "1",
      },
      [core.wasm.buffer as ArrayBuffer],
    );
    await ready;
    signal.throwIfAborted();
    canvas.focus();
    return {
      pause: () => {
        send({ cmd: "pause" });
      },
      resume: () => {
        send({ cmd: "resume" });
      },
      reset: () => {
        send({ cmd: "reset" });
      },
      saveState: (slot) => {
        send({ cmd: "save-state", slot });
      },
      loadState: (slot) => {
        send({ cmd: "load-state", slot });
      },
      setMuted: (value) => void (muted = value),
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
