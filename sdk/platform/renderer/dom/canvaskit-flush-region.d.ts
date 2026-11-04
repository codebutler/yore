// CanvasKit's `Surface.flush` takes an optional dirty rectangle
// (`[left, top, right, bottom]`, device px): a software surface then copies
// only that region of its pixels into its canvas (`putImageData` with a dirty
// rect); a WebGL surface ignores it. The vendored typings declare `flush()`
// with no parameter, so the browser types it here rather than editing
// `vendor/canvaskit/` (the renderer's own `SkiaSurface`, skia-api.ts, already
// declares the same signature).
export {};

declare module "../../../../vendor/canvaskit/canvaskit.cjs" {
  interface Surface {
    flush(dirtyRect?: readonly [number, number, number, number]): void;
  }
}
