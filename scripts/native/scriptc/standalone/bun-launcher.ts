// A packaged app run by a Bun-compiled executable inside its `.app`
// (`build-app.ts --bun`), until ScriptC compiles apps: the native library is
// the bundle's own (Contents/Resources/native), loaded through FFI, and
// layout is native Yoga from the libyore-yoga.dylib build-app puts beside it
// (an executable compiled ahead of time interprets wasm, which makes a
// relayout ~50x slower there; Yoga's wasm is only the fallback, said on
// stderr). A Wrench package's VMs run in the Wren worker over
// its reduced bindings. SVG images are drawn to pixels in a worker of their
// own, and a canvas's painter program in the painter worker. The workers
// (wren-worker.mjs, bidi-worker.mjs, svg-raster-worker.mjs,
// painter-worker.mjs) are entry points compiled into the executable beside
// main.ts, so they are
// started by those names: an executable compiled ahead of time runs no code
// from disk. The modules' other resources (wasm, fonts, icons, Wren sources)
// are read from the bundle's `Contents/Resources/app`
// (`Symbol.for("yore.packaged.resources")`, set from `process.execPath` before
// this module loads). Sound is the bundle's SDL (`openAudio`); the audio
// graph and decoder workers are compiled-in entries like the others.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import { createSvgRasterThread } from "../../../../sdk/platform/svg-raster-thread.ts";
import { nodeWorker } from "../../node-worker.ts";
import type { PainterWorkerInput } from "../../../../sdk/platform/drawing/painter-worker-factory.ts";
import type { PainterWorkerResponse } from "../../../../sdk/platform/drawing/painter-worker-protocol.ts";
import { wasmYogaEngine } from "../../../../sdk/platform/renderer/yoga-wasm-engine.ts";
import type { LayoutYogaEngine } from "../../../../sdk/platform/renderer/yoga-engine.ts";
import { nativeYogaOr } from "../yoga/bun-engine.ts";
import { runPackagedAppOn } from "../../../../shell/platforms/macos-app/run.ts";
import { createNativeStorage } from "../../storage.ts";
import { bunSqliteFileHost } from "../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { bunRealFileAttributes } from "../../../../sdk/platform/native/real-file-attributes.ts";
import { withinFolders } from "../../../../sdk/platform/native/open-folders.ts";
import { bunExchange, bunRenameNew } from "../../../../sdk/platform/native/real-file-rename.ts";
import { macInodePath } from "../../../../sdk/platform/native/macos/inode-path.ts";
import { createFileBlobs } from "../../../../sdk/platform/native/real-file-blobs.ts";
import { bunOpenHeld } from "../../../../sdk/platform/native/real-file-holds.ts";
import { createSdlAudio, type SoundIdentity } from "../../../../sdk/platform/native/audio/sdl.ts";
import { paceAudioOutput } from "../../../../sdk/platform/native/audio/pacer.ts";
import type {
  PackagedAppPlatform,
  PackagedAudio,
} from "../../../../shell/platforms/macos-app/run.ts";
import type { AppPackage } from "./package.ts";
import type {
  Request as WrenRequest,
  Response as WrenResponse,
} from "../../../../sdk/wren/worker-protocol.ts";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";

/** Ends the app with the reason when the compiled-in `worker`'s code is not
 *  in the executable: otherwise its waiters never settle, nothing is left
 *  running, and the app quits silently with status 0. (Bun reports the
 *  worker online before its module fails to load, so the load error's code
 *  is the signal, not when it arrives.) The callers keep `new Worker`'s
 *  specifier literal: a computed one makes Bun's bundler take in every file
 *  it could name. */
export function started(name: string, worker: Worker): Worker {
  worker.on("error", (error: unknown) => {
    const code: unknown = error instanceof Error ? Reflect.get(error, "code") : null;
    // MODULE_NOT_FOUND: not in the executable; ERR_MODULE_NOT_FOUND: a path
    // on disk that an executable compiled ahead of time will not load.
    if (code !== "MODULE_NOT_FOUND" && code !== "ERR_MODULE_NOT_FOUND") return;
    console.error(`${name} could not start:`, error);
    process.exit(1);
  });
  return worker;
}

/** The layout engine: native Yoga from the bundle (or `YORE_YOGA_LIBRARY`),
 *  unless `YORE_YOGA_ENGINE=wasm` asks for the wasm engine, or the library
 *  is missing or does not load (a stale bridge ABI: warned once,
 *  `nativeYogaOr`). `YORE_YOGA_DEBUG=1` says which engine it chose. */
function layoutEngine(bundled: string): LayoutYogaEngine {
  const library = process.env.YORE_YOGA_LIBRARY ?? bundled;
  const engine =
    process.env.YORE_YOGA_ENGINE === "wasm"
      ? wasmYogaEngine
      : nativeYogaOr(library, wasmYogaEngine);
  if (process.env.YORE_YOGA_DEBUG === "1")
    console.error(
      `[yoga] layout engine: ${engine === wasmYogaEngine ? "wasm" : `native (${library})`}`,
    );
  return engine;
}

/** The sound output: the bundle's SDL (the one the Skia library links,
 *  Contents/Resources/native), whose device thread reads the streams, pumped
 *  on a timer while something plays (the app's loop pumps nothing).
 *  `YORE_AUDIO_PACE_DEBUG=1` logs the pump's `[audio-pace]` lines: pumps,
 *  the longest gap between them, and pumps that found the queue empty. */
function openAudio(sdl: string, as?: SoundIdentity): PackagedAudio {
  const output = createSdlAudio(sdl, as);
  const stop = paceAudioOutput(output, {
    onError: (error) => {
      console.error("[audio] pump failed", error);
    },
    ...(process.env.YORE_AUDIO_PACE_DEBUG === "1"
      ? {
          report: (line: string) => {
            console.error(line);
          },
        }
      : {}),
  });
  return {
    output,
    dispose() {
      try {
        stop();
      } finally {
        output.dispose();
      }
    },
  };
}

/** The resource root's path (a `file:` URL the executable set). */
function resourceRoot(): string {
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not set");
  return fileURLToPath(root);
}

/** The file asset `path` names: a path from `root`, or the `file:` URL of a
 *  file under it (a picture named with `new URL("./x.png",
 *  import.meta.url)`). */
export function assetFile(root: string, path: string): string {
  const file = path.startsWith("file:") ? fileURLToPath(path) : join(root, path);
  if (relative(root, file).startsWith(".."))
    throw new Error(`No asset is outside the app: ${path}`);
  return file;
}

export async function runBunPackagedApp(
  pkg: AppPackage,
  /** The optional seams the app's code reaches (the build's choice). */
  bindings: readonly SingleAppBinding[],
  /** A Wrench package's Wren: binds its reduced bindings source (the
   *  emitted wren-bindings.ts) and VMs in the given workers (`wren.ts`'s
   *  bindPackagedWren), and returns the release. None for a native app,
   *  whose graph then holds nothing of Wren's. */
  bindWren?: (createWorker: () => Worker) => () => Promise<void>,
  /** Where the native code is: the bundle's dylibs unless given (a
   *  single-file executable's are `linkedLibraries()`). */
  libraries: BunPackagedLibraries = bundleLibraries(),
) {
  await withBunPackagedPlatform(libraries, bindWren, (platform, library) =>
    runPackagedAppOn(
      pkg,
      () => started("bidi-worker.mjs", new Worker("./bidi-worker.mjs")),
      platform,
      // The bundle's native library, for a binding whose worker loads it
      // (the PDF engine's).
      bindings.map(
        (bind): SingleAppBinding =>
          (host) =>
            bind({ ...host, ffiLibrary: library }),
      ),
    ),
  );
}

/** The Wren worker compiled into the executable (`wren-worker.mjs`):
 *  worker_threads carries no OffscreenCanvas, so its VMs draw on a command
 *  stream. */
export function commandStreamWrenWorker() {
  const raw = started("wren-worker.mjs", new Worker("./wren-worker.mjs"));
  return nodeWorker<WrenRequest, WrenResponse>(raw, (message, transfer) => {
    if (
      message.type === "surface" &&
      message.op === "attach" &&
      message.target.type !== "drawing-command-stream"
    )
      throw new Error("Native Wren workers require a command-stream drawing target");
    raw.postMessage(message, [...transfer]);
  });
}

/** A macOS bundle's native libraries (`Contents/Resources/native`). */
function bundleLibraries(): BunPackagedLibraries {
  const contents = resolve(dirname(process.execPath), "..");
  return {
    library: join(contents, "Resources/native/libyore-skia.dylib"),
    yoga: join(contents, "Resources/native/libyore-yoga.dylib"),
    sdl: join(contents, "Resources/native/libSDL3.0.dylib"),
    inodePath: macInodePath,
  };
}

/** A single-file macOS executable's native libraries (`build-app.ts
 *  --single`): Skia, Yoga and SDL are linked into the executable itself. */
export function linkedLibraries(): BunPackagedLibraries {
  const self = process.execPath;
  return { library: self, yoga: self, sdl: self, inodePath: macInodePath };
}

/** Where a Bun-compiled app's native code is: the macOS bundle's dylibs, or
 *  the executable itself where they are linked into it (iOS, single file). */
export interface BunPackagedLibraries {
  /** The Skia library (windows, the kit, the PDF engine's FFI). */
  readonly library: string;
  /** Native Yoga (`YORE_YOGA_LIBRARY` overrides it). */
  readonly yoga: string;
  /** SDL, for the sound output. */
  readonly sdl: string;
  /** Who plays, where the executable is not the app's own (Linux). */
  readonly soundAs?: SoundIdentity;
  /** Where an inode is now (macOS's /.vol), or null where the OS cannot say. */
  readonly inodePath: PackagedAppPlatform["inodePath"];
  /** It finds only files the app holds open (Linux's /proc). */
  readonly inodePathNeedsHold?: boolean;
  /** The folder the workers' entries are files in, for a shared runtime
   *  (Linux). A compiled executable carries them, started by name. */
  readonly workers?: string;
}

/** Runs `present` with a Bun-compiled app's platform over `paths`: FFI
 *  Skia, native Yoga, SVG rasterizing and painter workers compiled into the
 *  executable, the SDL sound output, and a Wrench package's Wren workers. */
export async function withBunPackagedPlatform(
  paths: BunPackagedLibraries,
  bindWren: ((createWorker: () => Worker) => () => Promise<void>) | undefined,
  present: (platform: PackagedAppPlatform, library: string) => Promise<void>,
) {
  const { library } = paths;
  const root = resourceRoot();
  /** The worker `name`: its file, or `compiled`, which names it literally. */
  const worker = (name: string, compiled: () => Worker) => {
    const folder = paths.workers;
    return started(name, folder === undefined ? compiled() : new Worker(join(folder, name)));
  };
  const svgRaster = createSvgRasterThread(
    () => nodeWorker(worker("svg-raster-worker.mjs", () => new Worker("./svg-raster-worker.mjs"))),
    library,
  );
  try {
    await present(
      {
        native: () => createNativeSkia(library, undefined, { systemFontFallback: true }),
        layout: { engine: layoutEngine(paths.yoga), threaded: false },
        async readAsset(path) {
          const bytes = await readFile(assetFile(root, path));
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
        readAssetNow(path) {
          const bytes = readFileSync(assetFile(root, path));
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
        rasterizeSvg: (bytes, signal) => svgRaster.rasterize(bytes, signal),
        storage: createNativeStorage,
        sqlite: bunSqliteFileHost,
        attributes: bunRealFileAttributes(),
        renameNew: bunRenameNew(),
        exchange: bunExchange(),
        within: withinFolders,
        inodePath: paths.inodePath,
        ...(paths.inodePathNeedsHold ? { inodePathNeedsHold: true } : {}),
        openHeld: bunOpenHeld,
        ...(process.platform === "linux" ? { openBlob: createFileBlobs().open } : {}),
        audio: () => openAudio(paths.sdl, paths.soundAs),
        painterWorker() {
          const raw = worker("painter-worker.mjs", () => new Worker("./painter-worker.mjs"));
          return nodeWorker<PainterWorkerInput, PainterWorkerResponse>(raw, (message, transfer) => {
            // worker_threads carries no OffscreenCanvas: the painter worker
            // draws with the bundle's Skia on a command stream.
            if (
              message.type === "surface" &&
              message.op === "attach" &&
              message.target.type !== "drawing-command-stream"
            )
              throw new Error("Native painter workers require a command-stream drawing target");
            raw.postMessage(message, [...transfer]);
          });
        },
        ...(bindWren
          ? {
              wren: () =>
                bindWren(() => worker("wren-worker.mjs", () => new Worker("./wren-worker.mjs"))),
            }
          : {}),
      },
      library,
    );
  } finally {
    await svgRaster.dispose();
  }
}
