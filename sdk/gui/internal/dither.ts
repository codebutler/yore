// Shared ordered-dither paint value. Tile allocation and pattern realization
// belong to the renderer; applications only carry this closed value.

import type { CanvasDither } from "../../platform/renderer/canvas-values-contract.ts";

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
