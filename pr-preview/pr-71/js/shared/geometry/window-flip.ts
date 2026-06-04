// Window minimize/restore FLIP math — the PURE geometry core (realm-agnostic, no
// DOM; headless-testable). Given the window's current rect and its target rect
// (the task button it collapses into), compute the composited transform that
// maps the window ONTO the target: a translate of the center delta + a scale of
// the size ratio. The DOM applier formats this into a CSS `translate()/scale()`
// + transition; a non-DOM backend consumes the same numbers. Minimize animates
// rest→target; restore starts at target and animates back to rest (identity).
//
// Spec: the whole window (contents included) shrinks as ONE composited layer
// (transform never triggers layout), landing on the task button's FULL footprint
// (both axes) so the post-morph hide is imperceptible.

/** An axis-aligned rectangle in viewport coordinates (CSS px). */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The composited transform mapping one rect onto another: center-delta + size-ratio. */
export interface FlipTransform {
  /** Translate (CSS px) of the window center toward the target center. */
  dx: number;
  dy: number;
  /** Scale ratio (target size / window size). Falls back to 0.1 for a zero-size window. */
  scaleX: number;
  scaleY: number;
}

/**
 * Compute the FLIP transform that maps `from` (the window's current rect) onto
 * `to` (the task button rect). Pure: numbers in, numbers out.
 */
export function computeFlipTransform(from: Rect, to: Rect): FlipTransform {
  return {
    dx: to.left + to.width / 2 - (from.left + from.width / 2),
    dy: to.top + to.height / 2 - (from.top + from.height / 2),
    scaleX: from.width ? to.width / from.width : 0.1,
    scaleY: from.height ? to.height / from.height : 0.1,
  };
}

/** Format a {@link FlipTransform} into a CSS `transform` value (DOM applier helper). */
export function flipTransformToCss(t: FlipTransform): string {
  return `translate(${t.dx}px, ${t.dy}px) scale(${t.scaleX}, ${t.scaleY})`;
}
