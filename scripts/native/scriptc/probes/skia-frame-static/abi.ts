// scriptc implementation of SkiaAbi: signature-only declarations that
// ffi.json (format 7) binds to the statically linked C symbols.
import type { SkiaAbi } from "./contract.ts";

declare function ys_version(): number;
declare function ys_live(): number;
declare function ys_error(): bigint;
// ys_error returns a const char *; format 7 has no string returns, so the
// pointer comes back as a bigint and libc copies it out: strlen, then
// bcopy(src, dst, len), whose trailing (dst, len) is one mutable-bytes span.
declare function cStrlen(pointer: bigint): bigint;
declare function cBcopy(source: bigint, destination: Uint8Array): void;
declare function ys_release(handle: number): number;
declare function ys_host_create(
  width: number,
  height: number,
  failStage: number,
  flags: number,
): number;
declare function ys_host_poll(host: number, out: Uint8Array): number;
declare function ys_host_close(host: number): number;
declare function ys_frame_acquire(host: number, revision: number, info: Uint8Array): number;
declare function ys_frame_present(frame: number, rects: Uint8Array, count: number): number;
declare function ys_surface_canvas(surface: number): number;
declare function ys_surface_snapshot(surface: number): number;
declare function ys_paint_create(): number;
declare function ys_paint_color(paint: number, r: number, g: number, b: number, a: number): number;
declare function ys_canvas_clear(
  canvas: number,
  r: number,
  g: number,
  b: number,
  a: number,
): number;
declare function ys_canvas_rect(canvas: number, ltrb: Uint8Array, paint: number): number;
declare function ys_canvas_circle(
  canvas: number,
  x: number,
  y: number,
  radius: number,
  paint: number,
): number;
declare function ys_canvas_read(
  canvas: number,
  x: number,
  y: number,
  w: number,
  h: number,
  pixels: Uint8Array,
  alpha: number,
): number;
declare function ys_image_png(image: number): number;
declare function ys_bytes_size(bytes: number): number;
declare function ys_bytes_copy(bytes: number, out: Uint8Array): number;

export const abi: SkiaAbi = {
  runtime: "scriptc",
  error() {
    const pointer = ys_error();
    if (pointer === 0n) return "";
    const text = new Uint8Array(Number(cStrlen(pointer)));
    if (text.length) cBcopy(pointer, text);
    return new TextDecoder().decode(text);
  },
  version: () => ys_version(),
  live: () => ys_live(),
  release: (handle) => ys_release(handle),
  hostCreate: (width, height, failStage, flags) => ys_host_create(width, height, failStage, flags),
  hostPoll: (host, out) => ys_host_poll(host, out),
  hostClose: (host) => ys_host_close(host),
  frameAcquire: (host, revision, info) => ys_frame_acquire(host, revision, info),
  framePresent: (frame, rects, count) => ys_frame_present(frame, rects, count),
  surfaceCanvas: (surface) => ys_surface_canvas(surface),
  surfaceSnapshot: (surface) => ys_surface_snapshot(surface),
  paintCreate: () => ys_paint_create(),
  paintColor: (paint, r, g, b, a) => ys_paint_color(paint, r, g, b, a),
  canvasClear: (canvas, r, g, b, a) => ys_canvas_clear(canvas, r, g, b, a),
  canvasRect: (canvas, ltrb, paint) => ys_canvas_rect(canvas, ltrb, paint),
  canvasCircle: (canvas, x, y, radius, paint) => ys_canvas_circle(canvas, x, y, radius, paint),
  canvasRead: (canvas, x, y, w, h, pixels, alpha) =>
    ys_canvas_read(canvas, x, y, w, h, pixels, alpha),
  imagePng: (image) => ys_image_png(image),
  bytesSize: (bytes) => ys_bytes_size(bytes),
  bytesCopy: (bytes, out) => ys_bytes_copy(bytes, out),
};
