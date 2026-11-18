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

interface ScalePart extends SliderSegment {
  readonly start: number;
  readonly end: number;
}

/** Per scale (by identity): its parts with the track fraction each starts
 *  and ends at, and the last range it was checked against. A scale is set
 *  once and read on every paint, pointer move and key, so the parts are not
 *  rebuilt each time. */
const scaleParts = new WeakMap<
  readonly SliderSegment[],
  { parts: readonly ScalePart[]; min: number; max: number; valid: boolean }
>();

/** The scale's segments with the track fraction each starts and ends at, or
 *  null when the scale does not apply to [min, max] (empty, or not matching
 *  the range — the widget refuses that at the setter, but a renderer can see
 *  the two arrive in separate updates): callers then map linearly. The last
 *  boundary is exactly 1. */
function boundaries(
  segments: readonly SliderSegment[],
  min: number,
  max: number,
): readonly ScalePart[] | null {
  if (segments.length === 0) return null;
  let cached = scaleParts.get(segments);
  if (!cached) {
    const total = segments.reduce((sum, segment) => sum + segment.share, 0);
    let start = 0;
    const parts = segments.map((segment, index) => {
      const end = index === segments.length - 1 ? 1 : start + segment.share / total;
      const part = { ...segment, start, end };
      start = end;
      return part;
    });
    cached = { parts, min: NaN, max: NaN, valid: false };
    scaleParts.set(segments, cached);
  }
  if (cached.min !== min || cached.max !== max) {
    cached.valid = sliderScaleProblem(segments, min, max) === null;
    cached.min = min;
    cached.max = max;
  }
  return cached.valid ? cached.parts : null;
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

/** The track drawn as pieces, broken under each hatched mark: a missing
 *  value is a gap in the track (with one dim diagonal in it), so it reads as
 *  a break rather than a mark. Pieces shorter than 2 px are left out; with no
 *  hatched marks the track is one piece. */
export function sliderTrackPieces(
  track: Rect,
  band: Rect,
  placed: readonly MarkGeometry[],
  orientation: SliderOrientation,
): Rect[] {
  const vertical = orientation === "vertical";
  const lo = vertical ? track.top : track.left;
  const hi = vertical ? track.bottom : track.right;
  const gaps = placed
    .filter((mark) => mark.tone === "hatched")
    .map((mark) => sliderMarkBox(band, mark, orientation))
    .filter((box): box is Rect => box !== null)
    .map((box) =>
      vertical ? { start: box.top, end: box.bottom } : { start: box.left, end: box.right },
    )
    .sort((a, b) => a.start - b.start);
  const pieces: Rect[] = [];
  let from = lo;
  const piece = (a: number, b: number): void => {
    if (b - a < 2) return;
    pieces.push(
      vertical
        ? { ...track, top: a, bottom: b, height: b - a }
        : { ...track, left: a, right: b, width: b - a },
    );
  };
  for (const { start, end } of gaps) {
    if (end <= from) continue;
    piece(from, Math.min(start, hi));
    from = Math.max(from, end);
    if (from >= hi) break;
  }
  piece(from, hi);
  return pieces;
}

/** A hatched mark's one diagonal: bottom-left to top-right of its box, on
 *  pixel centres (both renderers draw it from here). */
export function sliderHatchLine(box: Rect): { x1: number; y1: number; x2: number; y2: number } {
  return { x1: box.left + 0.5, y1: box.bottom - 0.5, x2: box.right - 0.5, y2: box.top + 0.5 };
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

/** A labelled mark's text placed under the track. */
export interface PlacedSliderLabel {
  readonly text: string;
  /** The label's left edge and top, in the rect's coordinates. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/** The labels a horizontal slider draws under its track, in the marks'
 *  order: each centred on its mark, clamped inside the control, and skipped
 *  when it would come within `labelSpacing` of the one drawn before it.
 *  `widthOf` measures a label in the label face (`labelSize`, the UI face);
 *  each renderer measures with its own text engine. Empty for a vertical
 *  slider or one without labels. */
export function placeSliderLabels(
  rect: Rect,
  placed: readonly MarkGeometry[],
  orientation: SliderOrientation,
  widthOf: (text: string) => number,
): PlacedSliderLabel[] {
  if (orientation !== "horizontal") return [];
  const labels = placed.flatMap((mark) => {
    if (!mark.label) return [];
    const width = widthOf(mark.label);
    const left = Math.max(rect.left, Math.min(rect.right - width, mark.at - width / 2));
    return [{ text: mark.label, left, at: left + width / 2, width }];
  });
  if (labels.length === 0) return [];
  const keep = placeLabels(labels, SLIDER_DEFAULTS.labelSpacing);
  const top = sliderTrackBand(rect, true).bottom + SLIDER_DEFAULTS.labelGap;
  return labels.flatMap((label, index) =>
    keep[index] ? [{ text: label.text, left: label.left, top, width: label.width }] : [],
  );
}

/** How many positions a native control runs in under a piecewise scale. A
 *  native range can only step linearly, so under a scale it runs in track
 *  positions (0 to this, step 1) and the renderer converts at its edge. */
export const SLIDER_NATIVE_POSITIONS = 1000;

/** A native range's domain under a piecewise scale: the attributes it is
 *  given and the conversions between values and its positions. Null when
 *  the scale does not apply to [min, max] (empty, or not matching): the
 *  native range then runs in values, as an unscaled slider always has. */
export interface SliderNativeDomain {
  readonly min: 0;
  readonly max: typeof SLIDER_NATIVE_POSITIONS;
  readonly step: 1;
  /** The native position showing a value (rounded to a whole position). */
  toNative(value: number): number;
  /** The value at a native position, not snapped to the slider's step. */
  fromNative(position: number): number;
}

export function sliderNativeDomain(
  scale: readonly SliderSegment[] | undefined,
  min: number,
  max: number,
): SliderNativeDomain | null {
  if (!scale || !(max > min) || boundaries(scale, min, max) === null) return null;
  return {
    min: 0,
    max: SLIDER_NATIVE_POSITIONS,
    step: 1,
    toNative: (value) =>
      Math.round(scaleFraction(value, min, max, scale) * SLIDER_NATIVE_POSITIONS),
    fromNative: (position) => scaleValue(position / SLIDER_NATIVE_POSITIONS, min, max, scale),
  };
}
