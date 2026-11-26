import { bindMacosAppPlatform } from "./bindings.ts";
import { presentPackage } from "./presentation.ts";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { editorBidiWorkers } from "../../../sdk/gui/internal/editor-worker-factories.ts";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { macInodePath } from "../../../sdk/platform/native/macos/inode-path.ts";
import { nodeWorker } from "../../../scripts/native/node-worker.ts";
import { readEmbeddedAsset } from "../../../scripts/native/scriptc/fonts/embedded.ts";
import { createScriptcStorage } from "../../../scripts/native/scriptc/preferences.ts";
import { createStaticNativeSkia } from "../../../scripts/native/scriptc/skia/bindings.ts";
import { nativeYogaEngine } from "../../../scripts/native/scriptc/yoga/engine.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";

export async function runPackagedApp(pkg: AppPackage, createBidiWorker: () => Worker) {
  const appDataRoot = join(homedir(), "Library", "Application Support", "Yore");
  const profile = join(appDataRoot, pkg.initialApp);
  mkdirSync(profile, { recursive: true });
  const storage = createScriptcStorage(profile);
  try {
    const unbind = bindMacosAppPlatform(storage, bunRealFileOperations(macInodePath));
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
            appDataRoot,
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
