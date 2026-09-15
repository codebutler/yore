import type { LayoutState, PaintState } from "./types.ts";

export const PROGRESS_DEFAULTS = {
  height: 8,
  chunkyHeight: 18,
  borderOpacity: 0.35,
  fillOpacity: 0.55,
  chunkyOpacity: 0.85,
  chunkWidth: 11,
  chunkPeriod: 13,
  transitionMs: 200,
} as const;

/** One coherent indeterminate hatch phase, painted below the border and in the
 * native inner track. Adapters own raster/CSS realization and frame demand. */
export const PROGRESS_INDETERMINATE_RECIPE = {
  tileSize: 14,
  angleDegrees: -45,
  stops: [0.25, 0.5, 0.75] as const,
  hatchOpacity: 0.3,
  trackOpacity: 0.08,
  periodMs: 600,
  travelX: -14,
} as const;

export function progressDefaults(
  chunky: boolean,
  indeterminate = false,
): { layout: LayoutState; paint: PaintState } {
  return {
    layout: {
      width: { unit: "percent", value: 100 },
      height: {
        unit: "px",
        value: chunky ? PROGRESS_DEFAULTS.chunkyHeight : PROGRESS_DEFAULTS.height,
      },
      overflowX: "hidden",
      overflowY: "hidden",
    },
    paint: {
      background: indeterminate ? { rgb: [0, 0, 0], opacity: 0 } : { token: "input" },
      border: {
        width: 1,
        pattern: "solid",
        color: chunky
          ? { token: "foreground", opacity: 0.4 }
          : { token: "accent", opacity: PROGRESS_DEFAULTS.borderOpacity },
      },
    },
  };
}
