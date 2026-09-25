// Where the History panel's floating tool window opens: beside its document
// window, inside the desktop's working area. Pure, so it runs under bun test.

export interface PlacementRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacementArea {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export const HISTORY_FLOAT_WIDTH = 250;
export const HISTORY_FLOAT_GAP = 8;
// Room for a few steps, a few versions, and a preview.
export const HISTORY_FLOAT_MIN_HEIGHT = 440;

/** To the owner's right when it fits, else its left, else overlapping the
 *  working area's right edge; as tall as the owner (at least the minimum),
 *  never past the working area. */
export function historyFloatRect(
  owner: PlacementRect,
  area: PlacementArea,
): { x: number; y: number; width: number; height: number } {
  const width = HISTORY_FLOAT_WIDTH;
  const height = Math.min(Math.max(owner.height, HISTORY_FLOAT_MIN_HEIGHT), area.bottom - area.top);
  const right = owner.left + owner.width + HISTORY_FLOAT_GAP;
  const left = owner.left - HISTORY_FLOAT_GAP - width;
  const x =
    right + width <= area.right
      ? right
      : left >= area.left
        ? left
        : Math.max(area.left, area.right - width);
  const y = Math.max(area.top, Math.min(owner.top, area.bottom - height));
  return { x, y, width, height };
}
