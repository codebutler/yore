// A packaged app's process, whichever toolchain built it: its profile and
// storage, the macOS root's bindings, the editor's bidi workers, and the
// presentation. `launch.ts` runs it on ScriptC's static native bindings;
// a Bun-compiled executable runs it on the FFI ones.
import { bindMacosAppPlatform } from "./bindings.ts";
import { presentPackage } from "./presentation.ts";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { editorBidiWorkers } from "../../../sdk/gui/internal/editor-worker-factories.ts";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { macInodePath } from "../../../sdk/platform/native/macos/inode-path.ts";
import type { StorageHost } from "../../../sdk/platform/storage-host.ts";
import type { SqliteFileHost } from "../../../sdk/system/files/internal/backends/sqlite-host.ts";
import { nodeWorker } from "../../../scripts/native/node-worker.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import type { SingleAppBinding } from "./runtime.ts";
import { openSharedYoreStore, withSharedPreferences } from "./shared-store.ts";

/** What a toolchain gives the packaged app. */
export interface PackagedAppPlatform {
  /** The native Skia library (its windows, panels and kit). */
  native(): Parameters<typeof presentPackage>[1] & { dispose(): void };
  layout: Parameters<typeof presentPackage>[2];
  readAsset(path: string): Promise<ArrayBuffer>;
  /** The app's preferences store in its profile folder. */
  storage(profile: string): StorageHost & { dispose(): void };
  /** SQLite, for the settings and identity every app shares. */
  sqlite: SqliteFileHost;
}

export async function runPackagedAppOn(
  pkg: AppPackage,
  createBidiWorker: () => Worker,
  platform: PackagedAppPlatform,
  /** The optional seams the app's code reaches (the emitted main.ts's). */
  bindings: readonly SingleAppBinding[],
) {
  const appDataRoot = join(homedir(), "Library", "Application Support", "Yore");
  const profile = join(appDataRoot, pkg.initialApp);
  mkdirSync(profile, { recursive: true });
  // The system preferences and identity are Yore's, shared by every app
  // (in the root folder); the app's own state stays in its profile.
  const shared = openSharedYoreStore(appDataRoot, platform.sqlite);
  try {
    const own = platform.storage(profile);
    try {
      const storage = withSharedPreferences(own, shared);
      try {
        const unbind = bindMacosAppPlatform(
          storage,
          bunRealFileOperations(macInodePath),
          shared.identity,
        );
        try {
          const stopWorkers = editorBidiWorkers.bind(() => nodeWorker(createBidiWorker()));
          try {
            const native = platform.native();
            try {
              await presentPackage(
                pkg,
                native,
                platform.layout,
                (path) => platform.readAsset(path),
                appDataRoot,
                bindings,
              );
            } finally {
              native.dispose();
            }
          } finally {
            await stopWorkers();
          }
        } finally {
          unbind();
        }
      } finally {
        storage.dispose();
      }
    } finally {
      own.dispose();
    }
  } finally {
    shared.dispose();
  }
}
