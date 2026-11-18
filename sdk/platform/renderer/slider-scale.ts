// The Slider's piecewise scale and its marks: one mapping between values and
// positions along the track, shared by the toolkit (keys, drags), the Skia
// painter and the DOM renderer, so the thumb, the hit test and the marks can
// never disagree.
//
// A scale is a list of segments `{ from, to, share }` covering [min, max]
// contiguously. Each segment takes `share / total` of the track. An empty
// scale is linear. Positions here are FRACTIONS of the thumb's travel (0 at
// min, 1 at max); the renderer turns a fraction into pixels with the thumb
// geometry in `slider-defaults.ts`.

import type { Rect, SliderMark, SliderMarkTone, SliderSegment } from "./types.ts";
import { SLIDER_DEFAULTS, type SliderOrientation } from "./slider-defaults.ts";

/** A scale's problem, or null when it is valid for [min, max]. An empty scale
 *  is always valid (linear). */
export function sliderScaleProblem(
  segments: readonly SliderSegment[],
  min: number,
  max: number,
): string | null {
  if (segments.length === 0) return null;
  for (const [index, segment] of segments.entries()) {
    const { from, to, share } = segment;
    if (!Number.isFinite(from) || !Number.isFinite(to))
      return `segment ${String(index)} has a bound that is not a finite number`;
    if (!(from < to)) return `segment ${String(index)} must run from a smaller to a larger value`;
    if (!Number.isFinite(share) || !(share > 0))
      return `segment ${String(index)} needs a share greater than 0`;
    const next = segments[index + 1];
    if (next && next.from !== to)
      return `segments must be contiguous: segment ${String(index)} ends at ${String(to)} but the next starts at ${String(next.from)}`;
  }
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (first && first.from !== min)
    return `the first segment must start at the minimum ${String(min)}, not ${String(first.from)}`;
  if (last && last.to !== max)
    return `the last segment must end at the maximum ${String(max)}, not ${String(last.to)}`;
  return null;
}

/** The scale's segments with the track fraction each starts and ends at, or
 *  null when the scale does not apply to [min, max] (empty, or no longer
 *  matching a range changed after it was set): callers then map linearly. The
 *  last boundary is exactly 1. */
function boundaries(segments: readonly SliderSegment[], min: number, max: number) {
  if (segments.length === 0 || sliderScaleProblem(segments, min, max) !== null) return null;
  const total = segments.reduce((sum, segment) => sum + segment.share, 0);
  let start = 0;
  return segments.map((segment, index) => {
    const end = index === segments.length - 1 ? 1 : start + segment.share / total;
    const part = { ...segment, start, end };
    start = end;
    return part;
  });
}

const clamp01 = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0);

/** Where a value sits along the track, 0 (min) to 1 (max). Linear for an
 *  empty scale, with the same arithmetic the slider always used (including a
 *  span too large for a double). */
export function scaleFraction(
  value: number,
  min: number,
  max: number,
  scale: readonly SliderSegment[],
): number {
  if (max <= min) return 0;
  const parts = boundaries(scale, min, max);
  if (!parts) {
    const span = max - min;
    const fraction = Number.isFinite(span)
      ? (value - min) / span
      : (value / 2 - min / 2) / (max / 2 - min / 2);
    return clamp01(fraction);
  }
  if (!(value > min)) return 0;
  if (!(value < max)) return 1;
  for (const part of parts) {
    if (value === part.from) return part.start;
    if (value === part.to) return part.end;
    if (value < part.to)
      return part.start + ((value - part.from) / (part.to - part.from)) * (part.end - part.start);
  }
  return 1;
}

/** The value at a track fraction, 0 (min) to 1 (max), not snapped to the
 *  slider's step. The inverse of `scaleFraction`: exact at every segment
 *  boundary. */
export function scaleValue(
  fraction: number,
  min: number,
  max: number,
  scale: readonly SliderSegment[],
): number {
  const finite = clamp01(fraction);
  const parts = boundaries(scale, min, max);
  if (!parts || max <= min) return min * (1 - finite) + max * finite;
  if (finite === 0) return min;
  if (finite === 1) return max;
  for (const part of parts) {
    if (finite === part.start) return part.from;
    if (finite === part.end) return part.to;
    if (finite < part.end)
      return part.from + ((finite - part.start) / (part.end - part.start)) * (part.to - part.from);
  }
  return max;
}

/** One mark placed on a track. */
export interface MarkGeometry {
  /** Where the mark's centre is, in px: an x for a horizontal track, a y for
   *  a vertical one, in the same coordinates as the rect it was laid out in. */
  readonly at: number;
  readonly tone: SliderMarkTone;
  readonly label?: string;
}

/** Whether any mark carries a label, so the slider grows a label row. */
export function sliderMarksLabelled(marks: readonly SliderMark[] | undefined): boolean {
  return (marks ?? []).some((mark) => mark.label !== undefined && mark.label !== "");
}

/** Height of the label row a labelled horizontal slider adds under its
 *  track: the gap, then one line of the label face. A constant so both
 *  renderers lay the row out identically without measuring text. */
export function sliderLabelRowHeight(): number {
  return SLIDER_DEFAULTS.labelGap + Math.ceil(SLIDER_DEFAULTS.labelSize * 1.25);
}

/** The band of the control the track and thumb occupy: the whole rect, or its
 *  top `SLIDER_DEFAULTS.height` when a label row sits under it. */
export function sliderTrackBand(rect: Rect, labelled: boolean): Rect {
  if (!labelled) return rect;
  const height = Math.min(rect.height, SLIDER_DEFAULTS.height);
  return { ...rect, height, bottom: rect.top + height };
}

/** Where the thumb's box starts along the axis for a track fraction: its
 *  left edge on a horizontal track, its top edge on a vertical one. */
export function sliderThumbStart(
  band: Rect,
  fraction: number,
  orientation: SliderOrientation,
): number {
  const { borderWidth, thumbWidth } = SLIDER_DEFAULTS;
  const f = clamp01(fraction);
  if (orientation === "vertical")
    return (
      band.bottom -
      borderWidth -
      thumbWidth -
      Math.max(0, band.height - borderWidth * 2 - thumbWidth) * f
    );
  return band.left + borderWidth + Math.max(0, band.width - borderWidth * 2 - thumbWidth) * f;
}

/** The thumb centre's position along the axis for a track fraction. */
export function sliderThumbCentre(
  band: Rect,
  fraction: number,
  orientation: SliderOrientation,
): number {
  return sliderThumbStart(band, fraction, orientation) + SLIDER_DEFAULTS.thumbWidth / 2;
}

/** Each mark inside [min, max] placed on the track, in the marks' order.
 *  Marks outside the range are left out. */
export function sliderMarkGeometry(
  rect: Rect,
  range: Readonly<{ min: number; max: number }>,
  scale: readonly SliderSegment[],
  marks: readonly SliderMark[],
  orientation: SliderOrientation,
): MarkGeometry[] {
  const band = sliderTrackBand(rect, orientation === "horizontal" && sliderMarksLabelled(marks));
  const placed: MarkGeometry[] = [];
  for (const mark of marks) {
    if (!Number.isFinite(mark.value) || mark.value < range.min || mark.value > range.max) continue;
    const fraction = scaleFraction(mark.value, range.min, range.max, scale);
    placed.push({
      at: sliderThumbCentre(band, fraction, orientation),
      tone: mark.tone ?? "solid",
      ...(mark.label ? { label: mark.label } : {}),
    });
  }
  return placed;
}

/** The box a mark is drawn in, centred on the track's centre line across it
 *  and on `at` along it, snapped to whole pixels. A hatched mark is wider
 *  (`hatchWidth`). Null for a label-only mark. */
export function sliderMarkBox(
  band: Rect,
  mark: MarkGeometry,
  orientation: SliderOrientation,
): Rect | null {
  if (mark.tone === "none") return null;
  const along = mark.tone === "hatched" ? SLIDER_DEFAULTS.hatchWidth : SLIDER_DEFAULTS.markWidth;
  const across = SLIDER_DEFAULTS.markHeight;
  const start = Math.round(mark.at - along / 2);
  if (orientation === "vertical") {
    const left = Math.round(band.left + (band.width - across) / 2);
    return {
      left,
      top: start,
      width: across,
      height: along,
      right: left + across,
      bottom: start + along,
    };
  }
  const top = Math.round(band.top + (band.height - across) / 2);
  return {
    left: start,
    top,
    width: along,
    height: across,
    right: start + along,
    bottom: top + across,
  };
}

/** Which labels to draw, greedily from the first: an item is kept when its
 *  left edge (`at - width / 2`) is at least `gap` past the right edge of the
 *  last kept one. False means skipped. */
export function placeLabels(
  items: readonly { readonly at: number; readonly width: number }[],
  gap: number,
): boolean[] {
  let lastRight = -Infinity;
  return items.map(({ at, width }) => {
    const left = at - width / 2;
    if (left < lastRight + gap) return false;
    lastRight = left + width;
    return true;
  });
}
