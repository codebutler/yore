// CPU mirror of the interlace/wipe shaders' geometry — tested here,
// transcribed into GLSL in window-effects-{interlace,wipe}.ts. Keep them in
// step. The wipe shader additionally floors the band at 2 px so the line
// stays visible; that floor is resolution-dependent and lives only in GLSL.

/** How far (in progress) each odd 2 px band trails the even ones. */
export const INTERLACE_LAG = 0.15;

/**
 * Half-height (0..1 of the window, measured from the vertical center) that
 * band `row` has reached once `shown` of the arrival has played. Even bands
 * lead; odd bands start `INTERLACE_LAG` later and catch up by the end.
 */
export function interlaceReach(shown: number, row: number): number {
  const lag = (row % 2) * INTERLACE_LAG;
  return Math.min(1, Math.max(0, (shown - lag) / (1 - lag)));
}

/**
 * The wipe close at progress `p`: 0→0.6 the visible band collapses toward
 * the vertical center (`halfH`) while brightening (`glow`); 0.6→1 the
 * remaining line shrinks toward the horizontal center (`halfW`) and fades.
 */
export function wipeExtent(p: number): {
  halfH: number;
  halfW: number;
  glow: number;
  fade: number;
} {
  const collapse = Math.min(1, Math.max(0, p / 0.6));
  const shrink = Math.min(1, Math.max(0, (p - 0.6) / 0.4));
  return { halfH: 1 - collapse, halfW: 1 - shrink, glow: collapse, fade: 1 - shrink };
}
