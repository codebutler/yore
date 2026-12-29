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
  suffix: sharedLibrarySuffix,
} = runtimeFFI;
const dlopen = runtimeDlopen as unknown as (
  path: string,
  descriptors: typeof symbols,
) => { symbols: NativeSymbols };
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
    frameCallback: (call) => {
      const callback = new RuntimeCallback(
        (root: number, widget: number, pointer: number) =>
          call(root, widget, (a, b, c, d) => {
            new Float64Array(runtimeArrayBuffer(pointer, 0, 32)).set([a, b, c, d]);
          }),
        { args: ["f64", "f64", "ptr"], returns: "i32" },
      );
      return {
        register: (host) => library.symbols.ys_host_accessibility_frames(host, callback.ptr),
        close: () => {
          callback.close();
        },
      };
    },
    geometryCallback: (call) => {
      const callback = new RuntimeCallback(
        (
          kind: number,
          token: number,
          revision: number,
          start: number,
          end: number,
          pointer: number,
        ) =>
          call(kind, token, revision, start, end, (a, b, c, d) => {
            new Float64Array(runtimeArrayBuffer(pointer, 0, 32)).set([a, b, c, d]);
          }),
        { args: ["f64", "f64", "f64", "f64", "f64", "ptr"], returns: "i32" },
      );
      return {
        register: (host) => library.symbols.ys_host_text_geometry(host, callback.ptr),
        close: () => {
          callback.close();
        },
      };
    },
    loopWake: (call) => {
      // macOS: called by the runtime itself between its wait and its
      // dispatch, on the JavaScript thread, so a direct callback. Linux: by
      // the wait's own thread (yore-native's linux/wake.rs).
      const callback = new RuntimeCallback(
        () => {
          call();
        },
        { args: [], returns: "void", threadsafe: sharedLibrarySuffix === "so" },
      );
      return {
        install: () => library.symbols.ys_loop_install(callback.ptr),
        close: () => {
          callback.close();
        },
      };
    },
    clearFrameCallback: (host) => library.symbols.ys_host_accessibility_frames(host, null),
    clearGeometryCallback: (host) => library.symbols.ys_host_text_geometry(host, null),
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
