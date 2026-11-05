// Bun's FFI loader for the shared native Skia object implementation.
// Browser typechecking intentionally omits Bun ambient declarations.
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { symbols } from "./abi.ts";
import type { NativeSymbols } from "./abi.ts";
import { createNativeSkiaFromBindings } from "./objects.ts";
import type { NativeSkiaBindings } from "./objects.ts";
export * from "./objects.ts";

const {
  dlopen: runtimeDlopen,
  JSCallback: RuntimeCallback,
  toArrayBuffer: runtimeArrayBuffer,
} = runtimeFFI;
const dlopen: (path: string, descriptors: typeof symbols) => { symbols: NativeSymbols } =
  runtimeDlopen;
const libraries = new Map<
  string,
  { library: { symbols: NativeSymbols }; bindings: NativeSkiaBindings }
>();

/** Keep the dylib loaded for process lifetime. Callback and optional worker
 * extension handles retain their existing per-window ownership. */
function bindingsFor(path: string): NativeSkiaBindings {
  const existing = libraries.get(path);
  if (existing) return existing.bindings;
  const library = dlopen(path, symbols);
  const bindings: NativeSkiaBindings = {
    symbols: library.symbols,
    openWorkerSurface: () =>
      runtimeDlopen(path, {
        ys_worker_surface_import: { args: ["u32", "u32"], returns: "u32" },
      }),
    frameCallback: (call) =>
      new RuntimeCallback(call, {
        args: ["f64", "f64", "ptr"],
        returns: "i32",
      }),
    geometryCallback: (call) =>
      new RuntimeCallback(call, {
        args: ["f64", "f64", "f64", "f64", "f64", "ptr"],
        returns: "i32",
      }),
    writeFloat64x4: (pointer, values) => {
      new Float64Array(runtimeArrayBuffer(pointer, 0, 32)).set(values);
    },
  };
  libraries.set(path, { library, bindings });
  return bindings;
}

export function createNativeSkia(
  path: string,
  diagnostic?: (operation: string, duration: number) => void,
  options: { readonly systemFontFallback?: boolean } = {},
) {
  return createNativeSkiaFromBindings(bindingsFor(path), diagnostic, options);
}
