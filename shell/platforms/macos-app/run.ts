// A packaged app's process, whichever toolchain built it: its profile and
// storage, the macOS root's bindings, the editor's bidi workers, and the
// presentation. `launch.ts` runs it on ScriptC's static native bindings;
// a Bun-compiled executable runs it on the FFI ones.
import type { CanvasPixels } from "../../../sdk/platform/renderer/canvas-values-contract.ts";
import { bindStandaloneAppPlatform } from "./bindings.ts";
import { presentPackage, type StandaloneRoot } from "./presentation.ts";
import type { StandalonePlatform } from "../unavailable.ts";
import type { AssetReader } from "./window.ts";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { editorBidiWorkers } from "../../../sdk/gui/internal/editor-worker-factories.ts";
import type { HostWorker } from "../../../sdk/platform/host-worker.ts";
import {
  painterWorkers,
  type PainterWorkerInput,
} from "../../../sdk/platform/drawing/painter-worker-factory.ts";
import type { PainterWorkerResponse } from "../../../sdk/platform/drawing/painter-worker-protocol.ts";
import {
  bunRealFileOperations,
  type HeldDescriptor,
} from "../../../sdk/platform/native/real-files.ts";
import type { StorageHost } from "../../../sdk/platform/storage-host.ts";
import type { RealFileAttributes, RealFileOperations } from "../../../sdk/platform/real-files.ts";
import type { FileBlobs } from "../../../sdk/platform/native/real-file-blobs.ts";
import type { Exchange, RenameNew } from "../../../sdk/platform/native/real-file-move.ts";
import type { SqliteFileHost } from "../../../sdk/system/files/internal/backends/sqlite-host.ts";
import type { RealFileSystemOptions } from "../../../sdk/system/files/internal/real-file-system.ts";
import {
  createSqliteRealFileRecords,
  type RealFileRecords,
} from "../../../sdk/system/files/internal/real-file-records.ts";
import { nodeWorker } from "../../../scripts/native/node-worker.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import type { SingleAppBinding } from "./runtime.ts";
import type { NativeAudioOutput } from "../../../sdk/platform/native/audio/output.ts";
import { broughtSettingsFolder, withBroughtSettings } from "./brought-settings.ts";
import { openSharedYoreStore, withSharedPreferences } from "./shared-store.ts";

/** What a toolchain gives the packaged app. */
export interface PackagedAppPlatform {
  /** The native Skia library (its windows, panels and kit). */
  native(): Parameters<typeof presentPackage>[1] & { dispose(): void };
  layout: Parameters<typeof presentPackage>[2];
  readAsset(path: string): Promise<ArrayBuffer>;
  /** The same read done at once, where the assets are local: a mask drawn
   *  before its icon arrived then loads in that frame instead of blank. */
  readAssetNow?(path: string): ArrayBuffer;
  /** Draws an SVG image to pixels off the drawing thread, where the
   *  toolchain has a worker for it; without one the drawing thread draws
   *  it as the file arrives. */
  rasterizeSvg?(bytes: Uint8Array, signal?: AbortSignal): Promise<CanvasPixels>;
  /** The app's preferences store in its profile folder. */
  storage(profile: string): StorageHost & { dispose(): void };
  /** SQLite, for the settings and identity every app shares. */
  sqlite: SqliteFileHost;
  /** Yore attributes on real files (icon, desktop position), or null where
   *  the toolchain has none: they are then kept in the shared records. */
  attributes: RealFileAttributes | null;
  /** Where an inode is now (macOS's /.vol, as the toolchain reaches it). */
  inodePath: (device: number, inode: number) => Promise<string | null>;
  /** `inodePath` finds only files the app holds open (Linux). */
  readonly inodePathNeedsHold?: boolean;
  /** The rename that replaces nothing (Bun's `bunRenameNew`), where the
   *  toolchain can call it; without it a move claims the new name first. */
  readonly renameNew?: RenameNew | null;
  /** Two items that take each other's name (Bun's `bunExchange`), the same. */
  readonly exchange?: Exchange | null;
  /** Folders held open for an operation (open-folders.ts's `withinFolders`),
   *  where the toolchain can; without it an operation runs by name. */
  readonly within?: RealFileOperations["within"] | null;
  /** How a file is opened to hold it (real-files.ts's `openHeld`, or Bun's
   *  thread-pool `bunOpenHeld`): non-blocking, regular files only. */
  openHeld: (path: string) => Promise<HeldDescriptor | null>;
  /** Large files as Blobs that read them (Linux: `createFileBlobs`). */
  readonly blobs?: FileBlobs;
  /** Starts a painter worker, for a canvas's painter program
   *  (`canvasPainterWorker`), where the toolchain built one for the app's
   *  programs; without it, starting one fails saying so (`noPainterWorker`). */
  painterWorker?(): HostWorker<PainterWorkerInput, PainterWorkerResponse>;
  /** Opens the sound output (the bundle's SDL, pumped while it plays),
   *  where the toolchain has one; without it, the app's sound says it is
   *  unavailable. */
  audio?(): PackagedAudio;
  /** Binds a Wrench package's Wren VMs to their workers (`wren.ts`'s
   *  bindPackagedWren) and returns their release; none for a native app. */
  wren?(): () => Promise<void>;
}

/** Where a root keeps the packaged app's data, and what it presents it as. */
export interface PackagedAppRoot {
  /** The folder of the app data folders, the profiles and the file records. */
  readonly appData: string;
  /** The folder of the settings every app shares (`appData` when absent). */
  readonly settings?: string;
  /** What else is Yore's own there (`RealFileSystemOptions.closed`). */
  readonly closed: RealFileSystemOptions["closed"];
  readonly platformName: StandalonePlatform;
  /** What it presents the package as (the macOS app when absent). */
  readonly present?: StandaloneRoot;
  /** Binds what this platform has that no other standalone one does;
   *  returns its release. */
  bind?(app: { readonly id: string; readonly name: string }): () => void | Promise<void>;
}

export async function runPackagedAppOn(
  pkg: AppPackage,
  createBidiWorker: () => Worker,
  platform: PackagedAppPlatform,
  /** The optional seams the app's code reaches (the emitted main.ts's). */
  bindings: readonly SingleAppBinding[],
  root: PackagedAppRoot = {
    appData: join(homedir(), "Library", "Application Support", "Yore"),
    closed: { yore: [] },
    platformName: "macos-app",
  },
) {
  const appDataRoot = root.appData;
  const opened = openPackagedStorage(appDataRoot, pkg.initialApp, platform, root.settings);
  try {
    const { storage, identity, files } = opened;
    const unbind = bindStandaloneAppPlatform(
      root.platformName,
      storage,
      bunRealFileOperations(platform.inodePath, {
        attributes: platform.attributes,
        renameNew: platform.renameNew ?? null,
        exchange: platform.exchange ?? null,
        within: platform.within ?? null,
        openHeld: platform.openHeld,
        blobs: platform.blobs ?? null,
        ...(platform.inodePathNeedsHold ? { inodePathNeedsHold: true } : {}),
      }),
      identity,
    );
    let unbindOwn: (() => void | Promise<void>) | undefined;
    try {
      unbindOwn = root.bind?.({
        id: pkg.initialApp,
        name: pkg.catalog[pkg.initialApp]?.label ?? pkg.initialApp,
      });
      await withPackagedWorkers(
        {
          bidi: createBidiWorker,
          ...(platform.painterWorker ? { painter: platform.painterWorker.bind(platform) } : {}),
          ...(platform.wren ? { wren: platform.wren.bind(platform) } : {}),
        },
        () => platform.native(),
        async (native) => {
          // Opened when the app first makes a sound, and closed once its
          // last session has ended (its players and audio workers with it).
          const audio = platform.audio ? lazyAudio(platform.audio.bind(platform)) : null;
          try {
            await presentPackage(
              pkg,
              native,
              platform.layout,
              assetReader(platform),
              { appDataRoot, closed: root.closed, records: files },
              bindings,
              undefined,
              audio ? () => audio.open() : null,
              root.present,
            );
          } finally {
            audio?.dispose();
          }
        },
      );
    } finally {
      try {
        await unbindOwn?.();
      } finally {
        unbind();
      }
    }
  } finally {
    opened.dispose();
  }
}

/** A packaged app's sound output, and how the host that opened it closes
 *  it (its pump included). */
export interface PackagedAudio {
  readonly output: NativeAudioOutput;
  dispose(): void;
}

/** `open`'s sound, opened by the first `open()` and closed by `dispose`
 *  (when it was opened). */
export function lazyAudio(open: () => PackagedAudio) {
  let audio: PackagedAudio | null = null;
  let closed = false;
  return {
    open(): NativeAudioOutput {
      if (closed) throw new Error("The app's sound output is closed");
      return (audio ??= open()).output;
    },
    dispose() {
      closed = true;
      const opened = audio;
      audio = null;
      opened?.dispose();
    },
  };
}

/** The painter worker of a build that has none (a ScriptC build: the Bun
 *  build compiles the app's painter programs into one, and ScriptC's
 *  equivalent is not built yet): starting it fails, saying why. */
function noPainterWorker(): never {
  throw new Error(
    "This app was built with no painter worker, so a canvas's painter program cannot start: " +
      "a ScriptC build compiles none in yet (build the app with --bun)",
  );
}

/** Runs `present` over the native library `native` opens, with the app's
 *  workers bound: the editor's bidi worker, the painter worker where the
 *  toolchain built one, and a Wrench package's Wren workers (both
 *  launchers hand them here). The painter and Wren
 *  workers draw with the same Skia library, so they stop before it is
 *  disposed; every binding is given back however the run ends (a binding
 *  that fails included). */
export async function withPackagedWorkers<Native extends { dispose(): void }>(
  workers: {
    readonly bidi: () => Worker;
    readonly painter?: () => HostWorker<PainterWorkerInput, PainterWorkerResponse>;
    /** Binds the Wren workers; returns their release (idempotent). */
    readonly wren?: () => () => Promise<void>;
  },
  native: () => Native,
  present: (native: Native) => Promise<void>,
  /** Where they are bound (a test's own services). */
  services: {
    readonly bidi: typeof editorBidiWorkers;
    readonly painter: typeof painterWorkers;
  } = { bidi: editorBidiWorkers, painter: painterWorkers },
): Promise<void> {
  const stopBidi = services.bidi.bind(() => nodeWorker(workers.bidi()));
  try {
    const stopPainters = services.painter.bind(workers.painter ?? noPainterWorker);
    try {
      const stopWren = workers.wren?.() ?? null;
      try {
        const library = native();
        try {
          await present(library);
        } finally {
          try {
            await Promise.all([stopWren?.(), stopPainters()]);
          } finally {
            library.dispose();
          }
        }
      } finally {
        // Already stopped unless opening the library failed: the same stop.
        await stopWren?.();
      }
    } finally {
      await stopPainters();
    }
  } finally {
    await stopBidi();
  }
}

/** The packaged app's storage: the system preferences and identity every
 *  app shares (`Yore/settings.sqlite3`, `Yore/identity.sqlite3`), the
 *  records of real files every app shares (`Yore/files.sqlite3`: documents'
 *  ids across saves, and display fields where a volume keeps no attributes),
 *  and the app's own preferences in its launcher profile,
 *  `Yore/Profiles/<app id>/`.
 *  The profile is kept out of the app's data folder (`Yore/<app id>/`, the
 *  files' `appDataFolder`), which holds only what the app itself stores. */
export function openPackagedStorage(
  appDataRoot: string,
  appId: string,
  platform: Pick<PackagedAppPlatform, "storage" | "sqlite">,
  settings: string = appDataRoot,
) {
  const profile = join(appDataRoot, "Profiles", appId);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const shared = openSharedYoreStore(appDataRoot, platform.sqlite, settings);
  let files: RealFileRecords;
  try {
    files = createSqliteRealFileRecords(join(appDataRoot, "files.sqlite3"), platform.sqlite);
  } catch (error) {
    shared.dispose();
    throw error;
  }
  try {
    const own = withBroughtSettings(
      platform.storage(profile),
      broughtSettingsFolder(appDataRoot),
      (folder) => platform.storage(folder),
    );
    try {
      const storage = withSharedPreferences(own, shared);
      return {
        storage,
        identity: shared.identity,
        files,
        dispose() {
          try {
            storage.dispose();
            own.dispose();
          } finally {
            try {
              files.close();
            } finally {
              shared.dispose();
            }
          }
        },
      };
    } catch (error) {
      own.dispose();
      throw error;
    }
  } catch (error) {
    try {
      files.close();
    } finally {
      shared.dispose();
    }
    throw error;
  }
}

function assetReader(platform: PackagedAppPlatform): AssetReader {
  const read: AssetReader = (path) => platform.readAsset(path);
  if (platform.readAssetNow) {
    const now = platform.readAssetNow.bind(platform);
    read.now = now;
  }
  if (platform.rasterizeSvg) read.rasterizeSvg = platform.rasterizeSvg.bind(platform);
  return read;
}
