export interface SheetLayoutRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SheetLayoutArea {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

export interface SheetLayout {
  readonly parentLeft: number;
  readonly parentTop: number;
  readonly sheetLeft: number;
  readonly sheetTop: number;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), Math.max(low, high));

/**
 * Shrink-to-fit sheets hide the titlebar after the frame height has already
 * been frozen to the pre-hide measurement. That leftover band shows up as
 * blank space under the buttons. Use the shorter content height. Never grow
 * a sheet that was already content-sized, and ignore a measurement that
 * hasn't landed yet.
 */
export function fittedSheetFrameHeight(locked: number, content: number): number | null {
  if (!Number.isFinite(locked) || !Number.isFinite(content)) return null;
  if (!(content > 1) || content >= locked - 0.5) return null;
  return Math.ceil(content);
}

/**
 * Place a sheet directly below its parent's titlebar. When the sheet would
 * leave the working area, move the parent so the two windows remain attached
 * and fully visible as one unit.
 */
export function sheetLayout(
  parent: SheetLayoutRect,
  sheet: Pick<SheetLayoutRect, "width" | "height">,
  area: SheetLayoutArea,
  titlebarHeight: number,
  margin = 12,
): SheetLayout {
  const sheetCenter = clamp(
    parent.left + parent.width / 2,
    area.left + margin + sheet.width / 2,
    area.right - margin - sheet.width / 2,
  );
  const desiredSheetTop = clamp(
    parent.top + titlebarHeight,
    area.top + margin,
    area.bottom - margin - sheet.height,
  );
  const parentLeft = Math.round(
    clamp(sheetCenter - parent.width / 2, area.left + margin, area.right - margin - parent.width),
  );
  const parentTop = Math.round(
    clamp(
      desiredSheetTop - titlebarHeight,
      area.top + margin,
      area.bottom - margin - parent.height,
    ),
  );
  return {
    parentLeft,
    parentTop,
    sheetLeft: Math.round(parentLeft + parent.width / 2 - sheet.width / 2),
    sheetTop: Math.round(parentTop + titlebarHeight),
  };
}

/** Live glue: sheet hangs off the parent's current titlebar, and the genie
 *  neck is that same join. Effects must use this — not `screenRect()` —
 *  while the sheet host is skipped; skipped hosts do not refresh their
 *  hit-test transform, so GBC stays at the wrap seed (often 0,0). */
export function sheetGlueRects(
  parent: SheetLayoutRect,
  sheet: Pick<SheetLayoutRect, "width" | "height">,
  titlebarHeight: number,
): { sheet: SheetLayoutRect; neck: SheetLayoutRect } {
  const width = Math.max(1, sheet.width);
  const height = Math.max(0, sheet.height);
  const neckWidth = Math.min(parent.width, width);
  return {
    sheet: {
      left: Math.round(parent.left + parent.width / 2 - width / 2),
      top: Math.round(parent.top + titlebarHeight),
      width,
      height,
    },
    neck: {
      left: parent.left + (parent.width - neckWidth) / 2,
      top: parent.top + titlebarHeight,
      width: neckWidth,
      height: 0,
    },
  };
}
