import { presentPackage } from "./presentation.ts";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { editorBidiWorkers } from "../../../../sdk/gui/internal/editor-worker-factories.ts";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import { createSqliteUserFs } from "../../../../sdk/system/files/internal/backends/sqlite-user-fs.ts";
import { nodeWorker } from "../../node-worker.ts";
import { readEmbeddedAsset } from "../fonts/embedded.ts";
import { createScriptcStorage } from "../preferences.ts";
import { createStaticNativeSkia } from "../skia/bindings.ts";
import { scriptcSqliteFileHost } from "../sqlite.ts";
import { nativeYogaEngine } from "../yoga/engine.ts";
import type { AppPackage } from "./package.ts";

export async function runPackagedApp(pkg: AppPackage, createBidiWorker: () => Worker) {
  const profile = join(homedir(), "Library", "Application Support", "Yore", pkg.initialApp);
  mkdirSync(profile, { recursive: true });
  const storage = createScriptcStorage(profile);
  try {
    const unbind = bindStorageHost(storage);
    try {
      const stopWorkers = editorBidiWorkers.bind(() => nodeWorker(createBidiWorker()));
      try {
        const native = createStaticNativeSkia(undefined, { systemFontFallback: true });
        try {
          await presentPackage(
            pkg,
            native,
            { engine: nativeYogaEngine, threaded: false },
            readEmbeddedAsset,
            () => createSqliteUserFs({ rootDirectory: profile, host: scriptcSqliteFileHost }),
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
}
