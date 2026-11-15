import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SurfaceHostEvents } from "../../../sdk/platform/drawing/surface-host-contract.ts";
import { createNativeSurfaceHost, type NativeSurfaceHost } from "../skia-surface-host.ts";
import { createStaticNativeSkia } from "./skia/bindings.ts";
export type { NativeSurfaceRequest } from "../command-surface-request.ts";
export function createScriptcSurfaceHost(
  events: SurfaceHostEvents,
  options: { readonly assetRoot: string },
): NativeSurfaceHost {
  return createNativeSurfaceHost(
    events,
    () => {
      const backend = createStaticNativeSkia();
      return {
        kit: backend.kit,
        dispose: () => {
          backend.dispose();
        },
      };
    },
    (path) => readFileSync(join(options.assetRoot, path)),
  );
}
