// The slice of sdk/platform/native/skia/abi.h this probe calls. Every span is
// a Uint8Array view: scriptc's bytes / mutable-bytes classes take Uint8Array
// only, so both implementations view typed arrays as bytes at the call site.
// A (pointer, size_t) pair in C is ONE span argument here.
export interface SkiaAbi {
  /** The runtime this implementation binds through ("bun:ffi" or "scriptc"). */
  readonly runtime: string;
  /** ys_error's text ("" when none). */
  error(): string;
  version(): number;
  live(): number;
  release(handle: number): number;
  hostCreate(width: number, height: number, failStage: number, flags: number): number;
  /** out: 25 doubles (metal.mm ys_host_poll). */
  hostPoll(host: number, out: Uint8Array): number;
  hostClose(host: number): number;
  /** info: 2 int32s [buffer age, output surface handle]. */
  frameAcquire(host: number, revision: number, info: Uint8Array): number;
  /** rects: int32 [l,t,r,b] x count; count -1 = full damage. */
  framePresent(frame: number, rects: Uint8Array, count: number): number;
  surfaceCanvas(surface: number): number;
  surfaceSnapshot(surface: number): number;
  paintCreate(): number;
  paintColor(paint: number, r: number, g: number, b: number, a: number): number;
  canvasClear(canvas: number, r: number, g: number, b: number, a: number): number;
  /** ltrb: 4 floats. */
  canvasRect(canvas: number, ltrb: Uint8Array, paint: number): number;
  canvasCircle(canvas: number, x: number, y: number, radius: number, paint: number): number;
  /** alpha 3 = unpremultiplied RGBA8888. */
  canvasRead(
    canvas: number,
    x: number,
    y: number,
    w: number,
    h: number,
    pixels: Uint8Array,
    alpha: number,
  ): number;
  imagePng(image: number): number;
  bytesSize(bytes: number): number;
  bytesCopy(bytes: number, out: Uint8Array): number;
}
