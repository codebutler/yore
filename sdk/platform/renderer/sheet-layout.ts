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
