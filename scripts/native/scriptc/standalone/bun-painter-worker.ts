// A Bun-built packaged app's painter worker (build-app.ts bundles it as
// painter-worker.mjs and compiles it into the executable): the worker a
// canvas's painter program runs in (sdk/platform/drawing/painter-worker-host.ts
// starts it), drawing its pictures as a command stream with the bundle's own
// Skia library through FFI. An executable runs no code from disk, so the
// programs the app can start are compiled in beside the runtime and looked up
// by the path their URL names under the packaged resource root.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import type { PainterWorkerResponse } from "../../../../sdk/platform/drawing/painter-worker-protocol.ts";
import {
  startPainterWorker,
  type PainterWorkerIncoming,
} from "../../../../sdk/platform/drawing/painter-worker-runtime.ts";
import type { NativeSurfaceRequest } from "../../command-surface-request.ts";
import { nodeWorkerScope } from "../../node-worker.ts";
import { createNativeSurfaceHost } from "../../skia-surface-host.ts";
import { modulePath } from "./painter-program-path.ts";

/** Serves the painter worker over `programs`: each painter program the app
 *  can start, by its repo-relative path (painter-workers.ts). */
export function servePackagedPainterWorker(
  programs: Readonly<Record<string, () => Promise<unknown>>>,
): void {
  // Looked up in a Map: a path an object answers by inheritance
  // (`constructor`) is no program.
  const compiled = new Map(Object.entries(programs));
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not set");
  const library = join(
    resolve(dirname(process.execPath), ".."),
    "Resources/native/libyore-skia.dylib",
  );
  startPainterWorker(
    nodeWorkerScope<PainterWorkerIncoming<NativeSurfaceRequest>, PainterWorkerResponse>(),
    (events) =>
      createNativeSurfaceHost(
        events,
        // The system's fonts after the bundled ones, as on the main thread
        // (bun-launcher.ts): the program measures text the page then draws.
        () => createNativeSkia(library, undefined, { systemFontFallback: true }),
        (path) => readFileSync(join(fileURLToPath(root), path)),
      ),
    (url) => {
      // The program's path: a query or fragment names the same module
      // (painter-workers.ts reads it so).
      const path = modulePath(url.startsWith(root) ? url.slice(root.length) : url);
      const load = compiled.get(path);
      if (!load)
        return Promise.reject(
          new Error(`The painter program ${url} is not compiled into this app`),
        );
      return load();
    },
  );
}
