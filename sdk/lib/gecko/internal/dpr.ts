// HiDPI / devicePixelRatio clamping and backing-buffer sizing mirrored against
// firefox-wasm's gecko.js/js/protocol.ts (`DPR_MIN`, `DPR_MAX`, `DPR_DEFAULT`,
// `clampDpr`, `computeBackingSize`).

export const GECKO_DPR_MIN = 0.5;
export const GECKO_DPR_MAX = 4.0;
export const GECKO_DPR_DEFAULT = 1.0;

export interface GeckoBackingSize {
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly dpr: number;
  readonly physicalWidth: number;
  readonly physicalHeight: number;
}

/** Clamp a devicePixelRatio to [0.5, 4.0]. Omitted, non-finite, or <= 0 values
 *  fall back to 1.0 for backward compatibility with 1x engines. */
export function clampGeckoDpr(dpr: number | null | undefined): number {
  if (typeof dpr !== "number" || !Number.isFinite(dpr) || dpr <= 0) return GECKO_DPR_DEFAULT;
  if (dpr < GECKO_DPR_MIN) return GECKO_DPR_MIN;
  if (dpr > GECKO_DPR_MAX) return GECKO_DPR_MAX;
  return dpr;
}

/** Compute rounded CSS logical dimensions and rounded physical backing-buffer
 *  dimensions (`round(w * dpr) x round(h * dpr)`). */
export function computeGeckoBackingSize(
  logicalWidth: number,
  logicalHeight: number,
  rawDpr?: number | null,
): GeckoBackingSize {
  const lw = Math.max(1, Number.isFinite(logicalWidth) ? Math.round(logicalWidth) : 1);
  const lh = Math.max(1, Number.isFinite(logicalHeight) ? Math.round(logicalHeight) : 1);
  const dpr = clampGeckoDpr(rawDpr);
  return {
    logicalWidth: lw,
    logicalHeight: lh,
    dpr,
    physicalWidth: Math.max(1, Math.round(lw * dpr)),
    physicalHeight: Math.max(1, Math.round(lh * dpr)),
  };
}
