// The drawing a Bun-built packaged app's workers share (bun-painter-worker.ts,
// bun-wren-worker.ts): a surface host that draws its pictures as a command
// stream with the bundle's own Skia library through FFI, its fonts read from
// the packaged resource root.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNativeSkia } from "../../../../sdk/platform/native/skia/ffi.ts";
import type { SurfaceHostEvents } from "../../../../sdk/platform/drawing/surface-host-contract.ts";
import { createNativeSurfaceHost } from "../../skia-surface-host.ts";

/** The packaged resource root, as the `file:` URL the executable set. */
export function packagedResourceRoot(): string {
  const root: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.resources"));
  if (typeof root !== "string") throw new Error("The packaged resource root is not set");
  return root;
}

/** The bundle's Skia library, as the executable's prelude set it
 *  (build-app.ts `packagedResourceRootLines`). */
export function packagedNativeLibrary(): string {
  const library: unknown = Reflect.get(globalThis, Symbol.for("yore.packaged.native"));
  if (typeof library !== "string") throw new Error("The packaged native library is not set");
  return library;
}

/** A worker's surface host over the bundle's Skia library. Nothing packaged
 *  is read until a canvas attaches: a worker that never draws needs neither
 *  the library nor the resource root. */
export function packagedSurfaceHost(events: SurfaceHostEvents) {
  return createNativeSurfaceHost(
    events,
    // The system's fonts after the bundled ones, as on the main thread
    // (bun-launcher.ts): the program measures text the page then draws.
    () => createNativeSkia(packagedNativeLibrary(), undefined, { systemFontFallback: true }),
    (path) => readFileSync(join(fileURLToPath(packagedResourceRoot()), path)),
  );
}
