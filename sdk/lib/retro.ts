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

interface StoredRecord {
  readonly timestamp: number;
  readonly mode: number;
  readonly contents: Uint8Array | null;
}

/** Where a battery save the core writes under /data/saves/ lives on the
 *  desktop (RetroArch files them in a folder per core: "Gambatte/x.srm"). */
export function retroSavePath(key: string): string | null {
  if (!key.startsWith(CORE_SAVES)) return null;
  const rest = key.slice(CORE_SAVES.length).split("/").filter(Boolean);
  if (!rest.length || rest.some((part) => part === "." || part === "..")) return null;
  return `${SAVE_DIR}/${rest.join("/")}`;
}

/** The IDBFS records a launch starts from: each battery save, and before it
 *  every folder it sits in under /data/saves/ (RetroArch's per-core folder),
 *  since IDBFS restores a record only into a folder that exists. */
export function retroSaveRecords(
  files: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  timestamp: number,
): [string, StoredRecord][] {
  const records = new Map<string, StoredRecord>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    for (let depth = 1; depth < parts.length; depth++) {
      const folder = CORE_SAVES + parts.slice(0, depth).join("/");
      if (!records.has(folder)) records.set(folder, { timestamp, mode: 16877, contents: null });
    }
    records.set(CORE_SAVES + parts.join("/"), { timestamp, mode: 33206, contents: file.bytes });
  }
  return [...records];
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

/** Cores already unpacked this session, by name. Fetching and unpacking a 7z
 *  core costs a few hundred milliseconds on every launch (mgba: ~480 ms); the
 *  catalog has five cores of a few megabytes each, so every one a launch has
 *  used is kept until the page goes. A failed unpack is dropped so the next
 *  launch tries again. */
const unpackedCores = new Map<string, Promise<UnpackedCore>>();

/** The core's glue, wasm and save extension: unpacked once, then shared. The
 *  wasm is a copy the caller may transfer. */
async function loadCore(base: string, core: string, signal: AbortSignal): Promise<UnpackedCore> {
  const cached = unpackedCores.get(core);
  const started = performance.now();
  const pending = cached ?? startUnpack(base, core);
  const unpacked = await new Promise<UnpackedCore>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
  if (readLocalStorage("yore.retro.debug") === "1")
    console.debug(
      "[retro]",
      `core ${core} ${cached ? "from cache" : "unpacked"} in ${Math.round(performance.now() - started)} ms`,
    );
  return { ...unpacked, wasm: unpacked.wasm.slice() };
}

function startUnpack(base: string, core: string): Promise<UnpackedCore> {
  const pending = unpackCore(base, core);
  unpackedCores.set(core, pending);
  pending.catch(() => {
    if (unpackedCores.get(core) === pending) unpackedCores.delete(core);
  });
  return pending;
}

/** The core's glue, wasm and save extension, unpacked from its vendored
 *  archive by EmulatorJS's own extractor. Not tied to one launch's signal:
 *  the result is shared by every launch of the core. */
async function unpackCore(base: string, core: string): Promise<UnpackedCore> {
  const response = await fetch(
    new URL(`vendor/emulatorjs/data/cores/${core}-legacy-wasm.data`, base),
  );
  if (!response.ok) throw new Error(`Retro core ${core}: ${response.status}`);
  const archive = new Uint8Array(await response.arrayBuffer());
  const worker = new Worker(
    new URL("../platform/vendors/emulatorjs-extract-worker.ts", import.meta.url),
    { type: "module" },
  );
  try {
    const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => {
      const found: Record<string, Uint8Array> = {};
      worker.onerror = (event) => reject(new Error(event.message || "core extraction failed"));
      worker.onmessage = ({ data }) => {
        if (data?.t === 2) found[String(data.file)] = new Uint8Array(data.data);
        else if (data?.t === 1) resolve(found);
      };
      worker.postMessage(archive, [archive.buffer]);
    });
    const name = (suffix: string) => Object.keys(files).find((file) => file.endsWith(suffix));
    const js = name("_libretro.js");
    const wasm = name("_libretro.wasm");
    if (!js || !wasm) throw new Error(`Retro core ${core}: archive has no libretro build`);
    const info = name("core.json");
    const saveExt = info
      ? String(JSON.parse(new TextDecoder().decode(files[info])).save || "srm")
      : "srm";
    return { js: new TextDecoder().decode(files[js]), wasm: files[wasm]!, saveExt };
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
    loadCore(base, launch.core, signal),
    readVfsTree(SAVE_DIR, { ensure: true }),
  ]);
  if (!saved.length) saved.push(...(await importLegacySaves()));
  signal.throwIfAborted();
  const records = retroSaveRecords(saved, Date.now());

  // The core draws at the display's density, so a 2x display shows its
  // pixels sharp instead of a 1x picture scaled up.
  const box = canvas.measureLayout();
  const scale = environmentOf(canvas).services.geometry.read().scale || 1;
  const backing = (size: number) => Math.round(size * scale);
  const width = Math.max(256, Math.round(box.width));
  const height = Math.max(224, Math.round(box.height));
  const transfer = transferCanvasToWorker(canvas, backing(width), backing(height), {
    context: "webgl",
  });
  const worker = new Worker(new URL("./retro/internal/retro-worker.ts", import.meta.url), {
    type: "module",
  });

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
    if (!disposed) worker.postMessage({ type: "command", command });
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
    const index = RETRO_KEYS[key.code];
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
      worker.postMessage({
        type: "resize",
        width: backing(sample.width),
        height: backing(sample.height),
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
        worker.postMessage({ type: "quit" });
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

  worker.onmessage = ({ data }) => {
    if (data.type === "quit-done") return quitResolve?.();
    if (data.type === "store") return store(data.key, data.record);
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
  const timer = setTimeout(
    () => readyReject(new Error("The console did not start within 60 seconds")),
    60_000,
  );
  try {
    postCanvasToWorker(
      worker,
      transfer,
      {
        type: "boot",
        base,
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
      pause: () => send({ cmd: "pause" }),
      resume: () => send({ cmd: "resume" }),
      reset: () => send({ cmd: "reset" }),
      saveState: (slot) => send({ cmd: "save-state", slot }),
      loadState: (slot) => send({ cmd: "load-state", slot }),
      setMuted: (value) => void (muted = value),
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
