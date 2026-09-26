// Shared ordered-dither paint value. Tile allocation and pattern realization
// belong to the renderer; applications only carry this closed value.

import type { CanvasDither } from "../../platform/renderer/canvas-values-contract.ts";

/** 4×4 Bayer ordered-dither matrix (thresholds 0..15). A pixel at (x, y) is
 *  painted when BAYER4[y][x] / 16 < density. */
export const BAYER4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** A renderer-neutral repeating 4×4 Bayer halftone of `color` over `surface`. */
export function ditherPattern(
  color: string,
  density: number,
  surface = "transparent",
): CanvasDither {
  return {
    type: "dither",
    color,
    density: Math.max(0, Math.min(1, density)),
    surface,
  };
}
