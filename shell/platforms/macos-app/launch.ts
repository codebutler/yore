// The ScriptC-compiled app's entry: the packaged app on ScriptC's static
// native bindings, embedded assets and native Yoga.
import type { Worker } from "node:worker_threads";
import {
  readEmbeddedAsset,
  readEmbeddedBytes,
} from "../../../scripts/native/scriptc/fonts/embedded.ts";
import { createScriptcStorage } from "../../../scripts/native/scriptc/preferences.ts";
import { scriptcSqliteFileHost } from "../../../scripts/native/scriptc/sqlite.ts";
import {
  scriptcInodePath,
  scriptcRealFileAttributes,
} from "../../../scripts/native/scriptc/real-files.ts";
import { createStaticNativeSkia } from "../../../scripts/native/scriptc/skia/bindings.ts";
import { nativeYogaEngine } from "../../../scripts/native/scriptc/yoga/engine.ts";
import type { AppPackage } from "../../../scripts/native/scriptc/standalone/package.ts";
import { openHeld } from "../../../sdk/platform/native/real-files.ts";
import { runPackagedAppOn } from "./run.ts";
import type { SingleAppBinding } from "./runtime.ts";

export async function runPackagedApp(
  pkg: AppPackage,
  createBidiWorker: () => Worker,
  /** The optional seams the app's code reaches (the build's choice). */
  bindings: readonly SingleAppBinding[],
  /** A Wrench package's Wren: binds its reduced bindings source and VMs to
   *  their workers (`wren.ts`'s bindPackagedWren) and returns the release.
   *  The run stops them before the static Skia they draw with goes. None
   *  for a native app. */
  wren?: () => () => Promise<void>,
) {
  await runPackagedAppOn(
    pkg,
    createBidiWorker,
    {
      native: () => createStaticNativeSkia(undefined, { systemFontFallback: true }),
      layout: { engine: nativeYogaEngine, threaded: false },
      readAsset: readEmbeddedAsset,
      readAssetNow: (path) => readEmbeddedBytes(path).buffer,
      storage: createScriptcStorage,
      sqlite: scriptcSqliteFileHost,
      attributes: scriptcRealFileAttributes(),
      inodePath: scriptcInodePath,
      openHeld,
      ...(wren ? { wren } : {}),
    },
    bindings,
  );
}
