import type { RectLike } from "./window-effects-dissolve-model.ts";
export const COLS = 16;
export const ROWS = 48;
const SPREAD = 0.65;
export const BASE_DURATION = 480;

/** The part of the rect a mesh covers, in unit coordinates of the whole. */
export interface GenieRange {
  readonly u0: number;
  readonly u1: number;
  readonly v0: number;
  readonly v1: number;
}
const WHOLE: GenieRange = { u0: 0, u1: 1, v0: 0, v1: 1 };

function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

// Build clip-space vertex positions for genie progress p∈[0,1]. `topLead` flips
// which edge leads into the neck: the dock is BELOW a minimized window so the
// bottom leads (default); a sheet's parent is ABOVE it, so the top must lead or
// the mesh folds back over itself. `range` builds only a slice of the warp: a
// docked cluster pours in as one body over its bounding box, each window
// drawing its own part, and neighbouring slices share their seams.
export function buildGeniePositions(
  out: Float32Array,
  winRect: RectLike,
  targetRect: RectLike,
  p: number,
  vw: number,
  vh: number,
  topLead: boolean,
  range: GenieRange = WHOLE,
) {
  const wx0 = winRect.left;
  const wy0 = winRect.top;
  const ww = winRect.width;
  const wh = winRect.height;
  // Target = the narrow dock/task-button footprint the window pours into.
  // Converge onto the NEAR edge of that footprint (not its center):
  //   • minimize into a dock BELOW → top of the task button
  //   • sheet pouring UP into a parent → bottom of the neck strip
  // Using the center left the minimize neck half a button-height too low.
  const tx0 = targetRect.left;
  const tw = targetRect.width;
  const ty = topLead ? targetRect.top + targetRect.height : targetRect.top;

  let k = 0;
  for (let r = 0; r <= ROWS; r++) {
    const v = range.v0 + ((range.v1 - range.v0) * r) / ROWS;
    // The leading edge reaches the target first; the trailing edge lags by up to
    // SPREAD (that lag is the stretched neck). Bottom leads by default; top leads
    // when topLead is set.
    const lag = topLead ? v : 1 - v;
    const phase = Math.min(1, Math.max(0, p * (1 + SPREAD) - lag * SPREAD));
    const t = easeInOut(phase);
    const rowY = wy0 + v * wh;
    for (let c = 0; c <= COLS; c++) {
      const u = range.u0 + ((range.u1 - range.u0) * c) / COLS;
      const winX = wx0 + u * ww;
      const tgtX = tx0 + u * tw;
      const x = winX + (tgtX - winX) * t;
      const y = rowY + (ty - rowY) * t;
      // pixel → clip space
      out[k++] = (x / vw) * 2 - 1;
      out[k++] = 1 - (y / vh) * 2;
    }
  }
}
