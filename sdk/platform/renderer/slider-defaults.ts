import type { Rect, SliderMark, SliderSegment } from "./types.ts";
import {
  scaleFraction,
  sliderLabelRowHeight,
  sliderMarksLabelled,
  sliderThumbStart,
  sliderTrackBand,
} from "./slider-scale.ts";

export const SLIDER_DEFAULTS = {
  cursor: "pointer",
  disabledCursor: "not-allowed",
  thumbCursor: "pointer",
  thumbActiveCursor: "grabbing",
  width: 129,
  height: 18,
  margin: 4,
  borderWidth: 1,
  trackHeight: 4,
  thumbWidth: 10,
  thumbHeight: 14,
  trackBorderOpacity: 0.4,
  thumbOpacity: 0.9,
  /** The thumb while pointed at or dragged. */
  thumbHoverOpacity: 1,
  thumbBorderOpacity: 0.4,
  disabledOpacity: 0.45,
  /** A mark across the track: a bar this wide (along) and tall (across). */
  markWidth: 3,
  markHeight: 8,
  /** A hatched mark's box along the track. */
  hatchWidth: 5,
  markOpacity: 0.8,
  hollowOpacity: 0.6,
  hatchOpacity: 0.45,
  /** Mark labels: the UI face at this size, this far under the track. */
  labelSize: 11,
  labelGap: 2,
  /** The least room between two drawn labels; a label closer to the one
   *  before it is skipped. */
  labelSpacing: 4,
} as const;

export type SliderOrientation = "horizontal" | "vertical";

/** The slider's intrinsic box for its axis. Vertical is the horizontal box
 *  transposed: the long side runs along the track, and the inline margin
 *  becomes a block margin so neighbours keep the same clearance. */
export function sliderIntrinsicSize(
  orientation: SliderOrientation = "horizontal",
  marks: readonly SliderMark[] = [],
) {
  const labelRow =
    orientation === "horizontal" && sliderMarksLabelled(marks) ? sliderLabelRowHeight() : 0;
  return orientation === "vertical"
    ? {
        width: SLIDER_DEFAULTS.height,
        height: SLIDER_DEFAULTS.width,
        margin: { left: 0, right: 0, top: SLIDER_DEFAULTS.margin, bottom: SLIDER_DEFAULTS.margin },
      }
    : {
        width: SLIDER_DEFAULTS.width,
        height: SLIDER_DEFAULTS.height + labelRow,
        margin: { left: SLIDER_DEFAULTS.margin, right: SLIDER_DEFAULTS.margin, top: 0, bottom: 0 },
      };
}

/** Track and thumb boxes. Horizontal maps min to the left edge; vertical
 *  maps min to the BOTTOM edge. The vertical thumb is the horizontal one
 *  turned a quarter: 14 wide across the track, 10 tall along it. The thumb
 *  sits at the value's position through the scale (`slider-scale.ts`; empty
 *  is linear). With labelled marks a horizontal track keeps the top
 *  `height` of the box and the labels take the row under it. */
export function sliderGeometry(
  rect: Rect,
  range: Readonly<{ min: number; max: number; value: number }>,
  orientation: SliderOrientation = "horizontal",
  scale: readonly SliderSegment[] = [],
  marks: readonly SliderMark[] = [],
) {
  const { min, max, value } = range;
  const fraction = scaleFraction(value, min, max, scale);
  const band = sliderTrackBand(rect, orientation === "horizontal" && sliderMarksLabelled(marks));
  const start = sliderThumbStart(band, fraction, orientation);
  const box = (left: number, top: number, width: number, height: number): Rect => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  if (orientation === "vertical")
    return {
      track: box(
        band.left + (band.width - SLIDER_DEFAULTS.trackHeight) / 2,
        band.top,
        SLIDER_DEFAULTS.trackHeight,
        band.height,
      ),
      thumb: box(
        band.left + (band.width - SLIDER_DEFAULTS.thumbHeight) / 2,
        start,
        SLIDER_DEFAULTS.thumbHeight,
        SLIDER_DEFAULTS.thumbWidth,
      ),
    };
  return {
    track: box(
      band.left,
      band.top + (band.height - SLIDER_DEFAULTS.trackHeight) / 2,
      band.width,
      SLIDER_DEFAULTS.trackHeight,
    ),
    thumb: box(
      start,
      band.top + (band.height - SLIDER_DEFAULTS.thumbHeight) / 2,
      SLIDER_DEFAULTS.thumbWidth,
      SLIDER_DEFAULTS.thumbHeight,
    ),
  };
}

/** The pointer's position along the track as a 0..1 fraction of the thumb's
 *  travel (thumb centre under the pointer), or null when the box leaves the
 *  thumb no travel. Vertical counts up from the bottom edge. This is a
 *  POSITION: the toolkit turns it into a value through the slider's scale
 *  (`scaleValue`), so a scale needs no handling here and is never applied
 *  twice. */
export function sliderPointerFraction(
  rect: Rect,
  point: Readonly<{ x: number; y: number }>,
  orientation: SliderOrientation = "horizontal",
): number | null {
  const vertical = orientation === "vertical";
  const travel =
    (vertical ? rect.height : rect.width) -
    SLIDER_DEFAULTS.borderWidth * 2 -
    SLIDER_DEFAULTS.thumbWidth;
  if (travel <= 0) return null;
  const along = vertical
    ? rect.bottom - point.y - SLIDER_DEFAULTS.thumbWidth / 2
    : point.x - rect.left - SLIDER_DEFAULTS.thumbWidth / 2;
  return Math.max(0, Math.min(1, along / travel));
}
