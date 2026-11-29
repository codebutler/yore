// The badge run's geometry (sdk/gui/styled-text.ts `badge`): an inline
// glyph with a short label set inside it. Both renderers lay a badge out
// with these numbers, so the DOM and Skia draw the same box and pick the
// same label size; each renderer only measures its own font.
//
// - The glyph is a square BADGE_EM times the text's size, its bottom
//   BADGE_DROP_EM below the baseline (centred on the text's middle, a little
//   taller than the letters, so a two-digit number fits inside at 12 px).
// - The label sits in the glyph's inner box: the square inset 18% on the
//   left and right and 22% on the top and bottom (the face of a road
//   shield, inside its rim).
// - The label is as large as the inner box is tall, then shrinks until its
//   measured width fits the inner width (whole pixels, rounded down), never
//   below BADGE_MIN_LABEL_PX. A
//   label still too wide at the minimum is clipped to the glyph.

/** The glyph's side, as a multiple of the text's font size. */
export const BADGE_EM = 1.4;
/** How far the glyph's bottom sits below the baseline, in ems. */
export const BADGE_DROP_EM = 0.3;
/** The inner box's inset on each side, as a share of the glyph's side. */
export const BADGE_INSET_X = 0.18;
export const BADGE_INSET_Y = 0.22;
/** The smallest label, in CSS pixels. */
export const BADGE_MIN_LABEL_PX = 8;

/** The glyph's side and its baseline (distance from its top), in pixels,
 *  for text of `fontPx`. */
export function badgeBox(fontPx: number): { size: number; baseline: number } {
  const size = fontPx * BADGE_EM;
  return { size, baseline: size - fontPx * BADGE_DROP_EM };
}

/** Where the label goes inside a glyph of side `size`. */
export function badgeInner(size: number): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  return {
    left: size * BADGE_INSET_X,
    top: size * BADGE_INSET_Y,
    width: size * (1 - 2 * BADGE_INSET_X),
    height: size * (1 - 2 * BADGE_INSET_Y),
  };
}

/** The label's font size in a glyph of side `size`, given how wide the label
 *  is per pixel of font size (its width at 1 px, measured in the run's
 *  font). */
export function badgeLabelPx(size: number, widthPerPx: number): number {
  const inner = badgeInner(size);
  const fit = widthPerPx > 0 ? Math.min(inner.height, inner.width / widthPerPx) : inner.height;
  // Whole pixels: a pixel face at a fractional size blurs.
  return Math.max(BADGE_MIN_LABEL_PX, Math.floor(fit));
}
