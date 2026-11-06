import { createNativeSkiaFromBindings } from "../../../../sdk/platform/native/skia/objects.ts";
import type { NativeSkiaBindings } from "../../../../sdk/platform/native/skia/objects.ts";
import { staticSymbols } from "./symbols.ts";
import {
  frameCallback,
  geometryCallback,
  clearFrameCallback,
  clearGeometryCallback,
} from "./callbacks.ts";

const bindings: NativeSkiaBindings = {
  symbols: staticSymbols,
  frameCallback,
  geometryCallback,
  clearFrameCallback,
  clearGeometryCallback,
  openWorkerSurface() {
    throw new Error("Static native Skia has no ANGLE worker-surface binding");
  },
};

export function createStaticNativeSkia(
  diagnostic?: (operation: string, duration: number) => void,
  options: { readonly systemFontFallback?: boolean } = {},
) {
  return createNativeSkiaFromBindings(bindings, diagnostic, options);
}
