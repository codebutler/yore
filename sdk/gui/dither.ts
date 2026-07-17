// sdk/gui/dither.ts — shared ordered-dither fills (the dither-kit / old-Mac
// halftone look). A chart fills its marks with a repeating CanvasPattern of
// `color` dots over `surface` instead of a flat color; coverage is set by
// `density` (0..1). Consumers: usage's sunburst, internals' perf meters,
// Amp's spectrum bars. Patterns are cached by (color, density, surface) and
// are valid on any 2D context, on-screen or offscreen.

/** 4×4 Bayer ordered-dither matrix (thresholds 0..15). A pixel at (x, y) is
 *  painted when BAYER4[y][x] / 16 < density. */
export const BAYER4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** The one createPattern-shaped seam both CanvasRenderingContext2D and
 *  OffscreenCanvasRenderingContext2D satisfy — keeps this module usable from
 *  no-DOM app code (webworker lib) and DOM drivers alike. */
interface PatternContext {
  createPattern(image: OffscreenCanvas, repetition: string | null): CanvasPattern | null;
}

const cache = new Map<string, CanvasPattern>();

/** A repeating 4×4 Bayer halftone of `color` over `surface` ("transparent"
 *  leaves the off pixels clear so the canvas background shows through).
 *  Returns null only if a 2D tile context is unavailable — fall back to a
 *  flat `color` fill. */
export function ditherPattern(
  ctx: PatternContext,
  color: string,
  density: number,
  surface = "transparent",
): CanvasPattern | null {
  const key = `${color}|${density}|${surface}`;
  let pattern = cache.get(key) ?? null;
  if (!pattern) {
    const tile = new OffscreenCanvas(4, 4);
    const tctx = tile.getContext("2d");
    if (!tctx) return null;
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        if (BAYER4[y][x] / 16 >= density) {
          if (surface === "transparent") continue;
          tctx.fillStyle = surface;
        } else {
          tctx.fillStyle = color;
        }
        tctx.fillRect(x, y, 1, 1);
      }
    }
    pattern = ctx.createPattern(tile, "repeat");
    if (pattern) cache.set(key, pattern);
  }
  return pattern;
}
