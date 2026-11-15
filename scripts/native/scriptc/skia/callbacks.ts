// Context-bearing retained callbacks. The native object owner replaces/clears
// the window's callback (or closes the window) before closing its registration.
import type {
  NativeSkiaBindings,
  NativeSkiaCallback,
} from "../../../../sdk/platform/native/skia/objects.ts";

type Frame = (root: number, widget: number, output: bigint) => number;
type Geometry = (
  kind: number,
  token: number,
  revision: number,
  start: number,
  end: number,
  output: bigint,
) => number;
declare function sc_frame_register(host: number, callback: Frame): number;
declare function sc_frame_release(callback: Frame): void;
declare function sc_geometry_register(host: number, callback: Geometry): number;
declare function sc_geometry_release(callback: Geometry): void;
declare function sc_frame_clear(host: number): number;
declare function sc_geometry_clear(host: number): number;
declare function sc_write_float4(output: bigint, a: number, b: number, c: number, d: number): void;

export const frameCallback: NativeSkiaBindings["frameCallback"] = (call): NativeSkiaCallback => {
  const callback: Frame = (root, widget, output) =>
    call(root, widget, (a, b, c, d) => {
      sc_write_float4(output, a, b, c, d);
    });
  let registered = false;
  let closed = false;
  return {
    register(host) {
      if (closed || registered) throw new Error("Native frame callback cannot be registered twice");
      const result = sc_frame_register(host, callback);
      // FFI pins the closure even when the C registration returns a failure.
      // The object owner then closes it before propagating that failure.
      registered = true;
      return result;
    },
    close() {
      if (closed) return;
      if (registered) sc_frame_release(callback);
      registered = false;
      closed = true;
    },
  };
};
export const geometryCallback: NativeSkiaBindings["geometryCallback"] = (
  call,
): NativeSkiaCallback => {
  const callback: Geometry = (kind, token, revision, start, end, output) =>
    call(kind, token, revision, start, end, (a, b, c, d) => {
      sc_write_float4(output, a, b, c, d);
    });
  let registered = false;
  let closed = false;
  return {
    register(host) {
      if (closed || registered)
        throw new Error("Native geometry callback cannot be registered twice");
      const result = sc_geometry_register(host, callback);
      registered = true;
      return result;
    },
    close() {
      if (closed) return;
      if (registered) sc_geometry_release(callback);
      registered = false;
      closed = true;
    },
  };
};
export const clearFrameCallback = (host: number): number => sc_frame_clear(host);
export const clearGeometryCallback = (host: number): number => sc_geometry_clear(host);
