// The native desktop's camera host (sdk/platform/camera.ts) over the native
// library's camera (skia/camera.mm): SDL3 frames as RGBA copies, Apple
// Vision's person mask computed off this thread. Every call is a short copy
// on the OS main thread (the library's boundary requires it).
//
// macOS asks the user once per app the first time a camera opens; `open`
// waits for that answer, and a refusal rejects with `NotAllowedError`, as in
// the browser.

// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import type {
  CameraCapture,
  CameraConstraints,
  CameraHost,
  CameraPixels,
  CameraSegmentation,
} from "../camera.ts";

interface CameraSymbols {
  ys_error(): { toString(): string };
  ys_release(handle: number): number;
  ys_bytes_size(handle: number): number;
  ys_bytes_copy(handle: number, bytes: Uint8Array, length: Uint8Array): number;
  ys_camera_open(width: number, height: number): number;
  ys_camera_state(handle: number): number;
  ys_camera_frame(handle: number, info: Float64Array, length: Float64Array): number;
  ys_camera_segment(handle: number, on: number): number;
  ys_camera_mask(handle: number, info: Float64Array, length: Float64Array): number;
}

// Buffers are passed twice so Bun samples each view's address and length
// together (as skia/ffi.ts's descriptors do).
const symbols = {
  ys_error: { args: [], returns: "cstring" },
  ys_release: { args: ["u32"], returns: "i32" },
  ys_bytes_size: { args: ["u32"], returns: "f64" },
  ys_bytes_copy: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_camera_open: { args: ["i32", "i32"], returns: "u32" },
  ys_camera_state: { args: ["u32"], returns: "i32" },
  ys_camera_frame: { args: ["u32", "buffer", "buffer_length"], returns: "u32" },
  ys_camera_segment: { args: ["u32", "i32"], returns: "i32" },
  ys_camera_mask: { args: ["u32", "buffer", "buffer_length"], returns: "u32" },
} as const;

const dlopen: (path: string, descriptors: typeof symbols) => { symbols: CameraSymbols } =
  runtimeFFI.dlopen;

/** How long to wait between looks at the user's camera-permission answer. */
const PERMISSION_POLL_MS = 50;

/** An error named as the browser names camera failures: the native side
 *  prefixes its message with the name (`NotFoundError: …`). */
function named(message: string): Error {
  const name = /^(NotFoundError|NotAllowedError): /.exec(message)?.[1];
  const error = new Error(name ? message.slice(name.length + 2) : message);
  if (name) error.name = name;
  return error;
}

/** The camera host over the native library at `library`. */
export function createNativeCameraHost(library: string): CameraHost {
  const s = dlopen(library, symbols).symbols;
  const failure = () => String(s.ys_error());

  /** Copies a Bytes handle's contents out and releases it. */
  function take(handle: number): Uint8Array {
    try {
      const bytes = new Uint8Array(s.ys_bytes_size(handle));
      if (bytes.length && s.ys_bytes_copy(handle, bytes, bytes) < 0) throw named(failure());
      return bytes;
    } finally {
      s.ys_release(handle);
    }
  }

  async function open(constraints: CameraConstraints): Promise<CameraCapture> {
    let handle = s.ys_camera_open(constraints.idealWidth ?? 320, constraints.idealHeight ?? 240);
    if (!handle) throw named(failure());
    const release = () => {
      if (!handle) return;
      s.ys_release(handle);
      handle = 0;
    };
    try {
      for (;;) {
        const state = s.ys_camera_state(handle);
        if (state === 1) break;
        if (state === -1) throw named("NotAllowedError: camera access was refused");
        if (state === -3)
          throw named(
            "NotAllowedError: macOS will not ask for the camera on behalf of the app that started this desktop",
          );
        if (state === -2) throw named(failure());
        await new Promise((resolve) => setTimeout(resolve, PERMISSION_POLL_MS));
        if (!handle) throw named("NotAllowedError: the camera was closed while asking");
      }
    } catch (error) {
      release();
      throw error;
    }
    const info = new Float64Array(2);
    let last: CameraPixels | null = null;
    let segmenting = false;
    let mask: CameraPixels | null = null;
    const segmentation: CameraSegmentation = {
      start() {
        if (!handle || segmenting) return;
        if (s.ys_camera_segment(handle, 1) < 0) throw named(failure());
        segmenting = true;
      },
      stop() {
        if (!handle || !segmenting) return;
        s.ys_camera_segment(handle, 0);
        segmenting = false;
        mask = null;
      },
      get loading() {
        return segmenting && !mask;
      },
      async mask() {
        if (!handle || !segmenting) return null;
        const bytes = s.ys_camera_mask(handle, info, info);
        if (bytes) mask = { width: info[0]!, height: info[1]!, data: take(bytes) };
        else if (failure()) throw named(failure());
        return mask;
      },
    };
    return {
      async frame() {
        if (!handle) return null;
        const bytes = s.ys_camera_frame(handle, info, info);
        if (bytes) last = { width: info[0]!, height: info[1]!, data: take(bytes) };
        else if (failure()) throw named(failure());
        return last;
      },
      segmentation,
      close: release,
    };
  }

  return { open };
}
