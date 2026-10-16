import type { Rect } from "./types.ts";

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
  focusOpacity: 0.7,
  disabledOpacity: 0.45,
} as const;

export type SliderOrientation = "horizontal" | "vertical";

/** The slider's intrinsic box for its axis. Vertical is the horizontal box
 *  transposed: the long side runs along the track, and the inline margin
 *  becomes a block margin so neighbours keep the same clearance. */
export function sliderIntrinsicSize(orientation: SliderOrientation = "horizontal") {
  return orientation === "vertical"
    ? {
        width: SLIDER_DEFAULTS.height,
        height: SLIDER_DEFAULTS.width,
        margin: { left: 0, right: 0, top: SLIDER_DEFAULTS.margin, bottom: SLIDER_DEFAULTS.margin },
      }
    : {
        width: SLIDER_DEFAULTS.width,
        height: SLIDER_DEFAULTS.height,
        margin: { left: SLIDER_DEFAULTS.margin, right: SLIDER_DEFAULTS.margin, top: 0, bottom: 0 },
      };
}

/** Track and thumb boxes. Horizontal maps min to the left edge; vertical
 *  maps min to the BOTTOM edge. The vertical thumb is the horizontal one
 *  turned a quarter: 14 wide across the track, 10 tall along it. */
export function sliderGeometry(
  rect: Rect,
  range: Readonly<{ min: number; max: number; value: number }>,
  orientation: SliderOrientation = "horizontal",
) {
  const { min, max, value } = range;
  const span = max - min;
  const fraction =
    max <= min
      ? 0
      : Number.isFinite(span)
        ? (value - min) / span
        : (value / 2 - min / 2) / (max / 2 - min / 2);
  const boundedFraction = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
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
        rect.left + (rect.width - SLIDER_DEFAULTS.trackHeight) / 2,
        rect.top,
        SLIDER_DEFAULTS.trackHeight,
        rect.height,
      ),
      thumb: box(
        rect.left + (rect.width - SLIDER_DEFAULTS.thumbHeight) / 2,
        rect.bottom -
          SLIDER_DEFAULTS.borderWidth -
          SLIDER_DEFAULTS.thumbWidth -
          Math.max(0, rect.height - SLIDER_DEFAULTS.borderWidth * 2 - SLIDER_DEFAULTS.thumbWidth) *
            boundedFraction,
        SLIDER_DEFAULTS.thumbHeight,
        SLIDER_DEFAULTS.thumbWidth,
      ),
    };
  return {
    track: box(
      rect.left,
      rect.top + (rect.height - SLIDER_DEFAULTS.trackHeight) / 2,
      rect.width,
      SLIDER_DEFAULTS.trackHeight,
    ),
    thumb: box(
      rect.left +
        SLIDER_DEFAULTS.borderWidth +
        Math.max(0, rect.width - SLIDER_DEFAULTS.borderWidth * 2 - SLIDER_DEFAULTS.thumbWidth) *
          boundedFraction,
      rect.top + (rect.height - SLIDER_DEFAULTS.thumbHeight) / 2,
      SLIDER_DEFAULTS.thumbWidth,
      SLIDER_DEFAULTS.thumbHeight,
    ),
  };
}

/** The pointer's position along the track as a 0..1 fraction of the value
 *  range (thumb centre under the pointer), or null when the box leaves the
 *  thumb no travel. Vertical counts up from the bottom edge. */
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
