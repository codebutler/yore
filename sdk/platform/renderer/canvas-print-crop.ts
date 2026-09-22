/** CSS-pixel box of a widget on the canvas, origin at the canvas top-left. */
export interface CanvasPrintRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Device-pixel source rect plus the CSS size of that same intersection. */
export interface CanvasPrintCrop {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
}

/**
 * Intersection of a widget rect with the canvas.
 *
 * A widget that starts above or left of the canvas keeps only the on-canvas
 * slice: the origin clamp comes out of the copy, so neighboring pixels are
 * not pulled in. A widget larger than the canvas reports that visible slice
 * for both the bitmap and the CSS size the print layout scales.
 * Returns null when the widget misses the canvas entirely.
 */
export function canvasPrintCrop(
  rect: CanvasPrintRect,
  canvas: { readonly width: number; readonly height: number },
  scale: number,
): CanvasPrintCrop | null {
  const safeScale = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const x0 = rect.left * safeScale;
  const y0 = rect.top * safeScale;
  const x1 = x0 + Math.max(0, rect.width) * safeScale;
  const y1 = y0 + Math.max(0, rect.height) * safeScale;
  const sx = Math.max(0, Math.min(canvas.width, x0));
  const sy = Math.max(0, Math.min(canvas.height, y0));
  const ex = Math.max(sx, Math.min(canvas.width, x1));
  const ey = Math.max(sy, Math.min(canvas.height, y1));
  const sw = Math.round(ex) - Math.round(sx);
  const sh = Math.round(ey) - Math.round(sy);
  if (sw <= 0 || sh <= 0) return null;
  return {
    sx: Math.round(sx),
    sy: Math.round(sy),
    sw,
    sh,
    cssWidth: sw / safeScale,
    cssHeight: sh / safeScale,
  };
}
