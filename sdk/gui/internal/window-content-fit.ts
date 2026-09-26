// One step of "grow the frame by exactly what the content is missing".
//
// Everything between a window's outer edge and some fixed-size picture inside
// it — chrome, plus whatever bands the app stacks around the picture — is a
// constant for a given layout, so a single measured delta lands the frame on
// the size that makes the picture exact. Pure so the arithmetic is testable
// without a renderer; `Window.sizeToContent` supplies the measurements.

export interface ContentFitSize {
  readonly width: number;
  readonly height: number;
}

/** Tolerance in px: sub-half-pixel residue is a rounded layout, not a misfit. */
const EPSILON = 0.5;

/** Is `measured` already the requested size, up to a rounded layout pixel? */
export function contentFitted(measured: ContentFitSize, target: ContentFitSize): boolean {
  return (
    Math.abs(target.width - measured.width) < EPSILON &&
    Math.abs(target.height - measured.height) < EPSILON
  );
}

/**
 * The frame size that would make `measured` equal `target`, or null when the
 * fit is already good (or would need a non-positive frame).
 */
export function nextFrameSizeForContent(
  frame: ContentFitSize,
  measured: ContentFitSize,
  target: ContentFitSize,
): { width: number; height: number } | null {
  if (contentFitted(measured, target)) return null;
  const dw = target.width - measured.width;
  const dh = target.height - measured.height;
  const next = { width: Math.round(frame.width + dw), height: Math.round(frame.height + dh) };
  if (next.width <= 0 || next.height <= 0) return null;
  return next;
}
