// Bun implementation of SkiaAbi over libyore-skia.dylib (bun:ffi), the same
// descriptors sdk/platform/native/skia/ffi.ts uses. The dylib is YORE_SKIA_DYLIB,
// else the link build.mjs leaves at $TMPDIR/skia-frame-static/libyore-skia.dylib.
// @ts-expect-error -- bun:ffi is provided only by the Bun runtime.
import { dlopen } from "bun:ffi";
import { tmpdir } from "node:os";
import type { SkiaAbi } from "./contract.ts";

const symbols = {
  ys_error: { args: [], returns: "cstring" },
  ys_version: { args: [], returns: "u32" },
  ys_live: { args: [], returns: "u32" },
  ys_release: { args: ["u32"], returns: "i32" },
  ys_host_create: { args: ["i32", "i32", "i32", "i32"], returns: "u32" },
  ys_host_poll: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
  ys_host_close: { args: ["u32"], returns: "i32" },
  ys_frame_acquire: { args: ["u32", "u32", "buffer", "buffer_length"], returns: "u32" },
  ys_frame_present: { args: ["u32", "buffer", "buffer_length", "i32"], returns: "i32" },
  ys_surface_canvas: { args: ["u32"], returns: "u32" },
  ys_surface_snapshot: { args: ["u32"], returns: "u32" },
  ys_paint_create: { args: [], returns: "u32" },
  ys_paint_color: { args: ["u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_canvas_clear: { args: ["u32", "f32", "f32", "f32", "f32"], returns: "i32" },
  ys_canvas_rect: { args: ["u32", "buffer", "buffer_length", "u32"], returns: "i32" },
  ys_canvas_circle: { args: ["u32", "f32", "f32", "f32", "u32"], returns: "i32" },
  ys_canvas_read: {
    args: ["u32", "i32", "i32", "i32", "i32", "buffer", "buffer_length", "i32"],
    returns: "i32",
  },
  ys_image_png: { args: ["u32"], returns: "u32" },
  ys_bytes_size: { args: ["u32"], returns: "f64" },
  ys_bytes_copy: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
} as const;

type Span = Uint8Array;
interface Symbols {
  ys_error(): { toString(): string } | null;
  ys_version(): number;
  ys_live(): number;
  ys_release(h: number): number;
  ys_host_create(w: number, h: number, f: number, flags: number): number;
  ys_host_poll(h: number, out: Span, n: Span): number;
  ys_host_close(h: number): number;
  ys_frame_acquire(h: number, revision: number, info: Span, n: Span): number;
  ys_frame_present(h: number, rects: Span, n: Span, count: number): number;
  ys_surface_canvas(h: number): number;
  ys_surface_snapshot(h: number): number;
  ys_paint_create(): number;
  ys_paint_color(h: number, r: number, g: number, b: number, a: number): number;
  ys_canvas_clear(h: number, r: number, g: number, b: number, a: number): number;
  ys_canvas_rect(h: number, p: Span, n: Span, paint: number): number;
  ys_canvas_circle(h: number, x: number, y: number, r: number, paint: number): number;
  ys_canvas_read(
    h: number,
    x: number,
    y: number,
    w: number,
    ht: number,
    px: Span,
    n: Span,
    alpha: number,
  ): number;
  ys_image_png(h: number): number;
  ys_bytes_size(h: number): number;
  ys_bytes_copy(h: number, out: Span, n: Span): number;
}
const open = dlopen as (path: string, descriptors: typeof symbols) => { symbols: Symbols };
const path = process.env.YORE_SKIA_DYLIB || `${tmpdir()}/skia-frame-static/libyore-skia.dylib`;
const s = open(path, symbols).symbols;

export const abi: SkiaAbi = {
  runtime: "bun:ffi",
  error: () => String(s.ys_error() ?? ""),
  version: () => s.ys_version(),
  live: () => s.ys_live(),
  release: (handle) => s.ys_release(handle),
  hostCreate: (width, height, failStage, flags) =>
    s.ys_host_create(width, height, failStage, flags),
  hostPoll: (host, out) => s.ys_host_poll(host, out, out),
  hostClose: (host) => s.ys_host_close(host),
  frameAcquire: (host, revision, info) => s.ys_frame_acquire(host, revision, info, info),
  framePresent: (frame, rects, count) => s.ys_frame_present(frame, rects, rects, count),
  surfaceCanvas: (surface) => s.ys_surface_canvas(surface),
  surfaceSnapshot: (surface) => s.ys_surface_snapshot(surface),
  paintCreate: () => s.ys_paint_create(),
  paintColor: (paint, r, g, b, a) => s.ys_paint_color(paint, r, g, b, a),
  canvasClear: (canvas, r, g, b, a) => s.ys_canvas_clear(canvas, r, g, b, a),
  canvasRect: (canvas, ltrb, paint) => s.ys_canvas_rect(canvas, ltrb, ltrb, paint),
  canvasCircle: (canvas, x, y, radius, paint) => s.ys_canvas_circle(canvas, x, y, radius, paint),
  canvasRead: (canvas, x, y, w, h, pixels, alpha) =>
    s.ys_canvas_read(canvas, x, y, w, h, pixels, pixels, alpha),
  imagePng: (image) => s.ys_image_png(image),
  bytesSize: (bytes) => s.ys_bytes_size(bytes),
  bytesCopy: (bytes, out) => s.ys_bytes_copy(bytes, out, out),
};
