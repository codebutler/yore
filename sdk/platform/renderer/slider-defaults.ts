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
  thumbBorderOpacity: 0.4,
  focusOpacity: 0.7,
  disabledOpacity: 0.45,
} as const;

export function sliderGeometry(
  rect: Rect,
  range: Readonly<{ min: number; max: number; value: number }>,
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
