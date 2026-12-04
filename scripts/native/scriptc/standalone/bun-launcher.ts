// A packaged app run by a Bun-compiled executable inside its `.app`
// (`build-app.ts --bun`), until ScriptC compiles apps: the native library is
// the bundle's own (Contents/Resources/native), loaded through FFI, and
// layout is Yoga's wasm. A Wrench package's VMs run in the bundle's Wren
// worker (Resources/app/wren-worker.mjs) over its reduced bindings. The modules' resources (workers, wasm, fonts, icons)
// are read from the resource root the executable was built with
// (`Symbol.for("yore.packaged.resources")`, set before this module loads).
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import { wasmYogaEngine } from "../../../../sdk/platform/renderer/yoga-wasm-engine.ts";
import { runPackagedAppOn } from "../../../../shell/platforms/macos-app/run.ts";
import { createNativeStorage } from "../../storage.ts";
import { bunSqliteFileHost } from "../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { bunRealFileAttributes } from "../../../../sdk/platform/native/real-file-attributes.ts";
import { macInodePath } from "../../../../sdk/platform/native/macos/inode-path.ts";
import { bunOpenHeld } from "../../../../sdk/platform/native/real-file-holds.ts";
import type { AppPackage } from "./package.ts";
import { bindPackagedWren } from "./wren.ts";
import type { GeneratedBindingsSource } from "../../../../sdk/wren/generated-bindings-source.ts";
import type { SingleAppBinding } from "../../../../shell/platforms/macos-app/runtime.ts";

/** The resource root's path (a `file:` URL the executable set). */
function resourceRoot(): string {
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not set");
  return fileURLToPath(root);
}

export async function runBunPackagedApp(
  pkg: AppPackage,
  /** The optional seams the app's code reaches (the build's choice). */
  bindings: readonly SingleAppBinding[],
  /** A Wrench package's Wren bindings, reduced to what its program reaches
   *  (the emitted wren-bindings.ts); none for a native app. */
  wren?: GeneratedBindingsSource,
) {
  const contents = resolve(dirname(process.execPath), "..");
  const library = join(contents, "Resources/native/libyore-skia.dylib");
  const root = resourceRoot();
  const releaseWren = wren
    ? bindPackagedWren(() => new Worker(join(contents, "Resources/app/wren-worker.mjs")), wren)
    : null;
  try {
    await runPackagedAppOn(
      pkg,
      () => new Worker(join(contents, "Resources/app/bidi-worker.mjs")),
      {
        native: () => createNativeSkia(library, undefined, { systemFontFallback: true }),
        layout: { engine: wasmYogaEngine, threaded: false },
        async readAsset(path) {
          const bytes = await readFile(join(root, path));
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
        storage: createNativeStorage,
        sqlite: bunSqliteFileHost,
        attributes: bunRealFileAttributes(),
        inodePath: macInodePath,
        openHeld: bunOpenHeld,
      },
      bindings,
    );
  } finally {
    await releaseWren?.();
  }
}
