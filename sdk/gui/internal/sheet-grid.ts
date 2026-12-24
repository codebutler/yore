import { propertyAt } from "../../std/record.ts";
// The spreadsheet grid's behaviour, as pure values: its geometry (column
// widths, row heights, which cells a viewport shows, where an anchored image
// sits), its selection and keyboard navigation, the fill handle's axis and
// the resize limits. The `Sheet` widget renders this with ordinary retained
// widgets on every renderer; nothing here knows a renderer, a widget or a
// browser, so it is tested headless (`sheet-grid.test.ts`).

/** A cell: its column (from 1, A) and row (from 1). */
export interface GridPoint {
  readonly col: number;
  readonly row: number;
}

/** A block of cells from one corner (the anchor) to the opposite one. */
export interface GridRange {
  readonly start: GridPoint;
  readonly end: GridPoint;
}

/** The active cell and the selected block (null: just the active cell). */
export interface GridSelectionState {
  readonly active: GridPoint;
  readonly selection: GridRange | null;
}

/** A rectangle in the grid body's own pixels (the cells start at 0, 0). */
export interface GridRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The grid's fixed facts: its usual size and its default and least cell sizes. */
export const SHEET_GRID = {
  cols: 26,
  rows: 100,
  colWidth: 80,
  rowHeight: 22,
  headerWidth: 36,
  headerHeight: 22,
  minColWidth: 28,
  minRowHeight: 16,
  minImageSize: 20,
} as const;

/** How many columns and rows a grid has. */
export interface GridSize {
  readonly cols: number;
  readonly rows: number;
}

/** The size of a sheet's grid: the usual one, or as far as something is in it
 *  or the active cell is, so that nothing in it is out of reach. No grid goes
 *  beyond ZZZ99999. */
export function gridSize(
  document: {
    readonly cells: Readonly<Record<string, unknown>>;
    readonly images: readonly { readonly anchor: GridPoint }[];
  },
  active: GridPoint,
): GridSize {
  let { cols, rows }: GridSize = SHEET_GRID;
  const reach = (address: string) => {
    const [, letters, row] = /^([A-Z]{1,3})([1-9]\d{0,4})$/.exec(address) ?? [];
    if (!letters || !row) return;
    const col = Array.from(letters).reduce(
      (sum, letter) => sum * 26 + letter.charCodeAt(0) - 64,
      0,
    );
    cols = Math.max(cols, col);
    rows = Math.max(rows, Number(row));
  };
  for (const address of Object.keys(document.cells)) reach(address);
  for (const { col, row } of [active, ...document.images.map((image) => image.anchor)])
    if (Number.isFinite(col)) reach(columnLetter(col) + String(row));
  return { cols, rows };
}

/** "A" for 1, "Z" for 26, "AA" for 27. */
export function columnLetter(col: number): string {
  let result = "";
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}

/**
 * One axis of the grid: `count` columns (or rows) of a default size, some
 * overridden. Offsets are prefix sums, so placing a cell and finding the cell
 * at a pixel are a lookup and a binary search however large the sheet is.
 */
export class GridAxis {
  readonly count: number;
  readonly #starts: Float64Array;

  constructor(count: number, defaultSize: number, sizeOf: (index: number) => number | undefined) {
    this.count = count;
    this.#starts = new Float64Array(count + 1);
    for (let index = 1; index <= count; index++)
      this.#starts[index] = this.#at(index - 1) + (sizeOf(index) || defaultSize);
  }

  #at(index: number): number {
    const value = this.#starts[index];
    if (value === undefined)
      throw new RangeError(`Grid axis offset ${String(index)} is out of range`);
    return value;
  }

  /** Where item `index` (from 1) starts. */
  start(index: number): number {
    return this.#at(Math.max(0, Math.min(this.count, index - 1)));
  }

  /** Item `index`'s size. */
  size(index: number): number {
    return this.start(index + 1) - this.start(index);
  }

  /** All the items, end to end. */
  get total(): number {
    return this.#at(this.count);
  }

  /** The item at an offset, clamped to the axis. */
  at(offset: number): number {
    let low = 1,
      high = this.count;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.#at(middle - 1) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  /** The items a viewport of `length` at `offset` shows, `overscan` more each side. */
  range(offset: number, length: number, overscan = 0): { first: number; last: number } {
    return {
      first: Math.max(1, this.at(offset) - overscan),
      last: Math.min(this.count, this.at(offset + Math.max(0, length - 1)) + overscan),
    };
  }
}

/** A sheet's two axes, from its column widths (by letter) and row heights (by number). */
export function gridAxes(
  cols: Readonly<Record<string, number>>,
  rows: Readonly<Record<string, number>>,
  size: GridSize = SHEET_GRID,
): { cols: GridAxis; rows: GridAxis } {
  return {
    cols: new GridAxis(size.cols, SHEET_GRID.colWidth, (col) => cols[columnLetter(col)]),
    rows: new GridAxis(size.rows, SHEET_GRID.rowHeight, (row) => rows[String(row)]),
  };
}

/** A cell's rectangle in the grid body. */
export function cellRect(axes: { cols: GridAxis; rows: GridAxis }, point: GridPoint): GridRect {
  return {
    left: axes.cols.start(point.col),
    top: axes.rows.start(point.row),
    width: axes.cols.size(point.col),
    height: axes.rows.size(point.row),
  };
}

/** The rectangle covering a block of cells. */
export function rangeRect(axes: { cols: GridAxis; rows: GridAxis }, range: GridRange): GridRect {
  const { c0, c1, r0, r1 } = rangeBounds(range);
  const left = axes.cols.start(c0),
    top = axes.rows.start(r0);
  return {
    left,
    top,
    width: axes.cols.start(c1 + 1) - left,
    height: axes.rows.start(r1 + 1) - top,
  };
}

/** The cell at a point in the grid body (clamped to the grid). */
export function cellAt(axes: { cols: GridAxis; rows: GridAxis }, x: number, y: number): GridPoint {
  return { col: axes.cols.at(x), row: axes.rows.at(y) };
}

/** An image anchor (a cell and an offset into it) in grid-body pixels. */
export function anchorPoint(
  axes: { cols: GridAxis; rows: GridAxis },
  anchor: GridPoint & { readonly dx?: number; readonly dy?: number },
): { x: number; y: number } {
  return {
    x: axes.cols.start(anchor.col) + (anchor.dx || 0),
    y: axes.rows.start(anchor.row) + (anchor.dy || 0),
  };
}

/** The anchor (cell and offset into it) of a point in grid-body pixels. */
export function pointAnchor(
  axes: { cols: GridAxis; rows: GridAxis },
  x: number,
  y: number,
): GridPoint & { dx: number; dy: number } {
  const col = axes.cols.at(x),
    row = axes.rows.at(y);
  return {
    col,
    row,
    dx: Math.max(0, x - axes.cols.start(col)),
    dy: Math.max(0, y - axes.rows.start(row)),
  };
}

/** A range's corners, ordered. */
export function rangeBounds(range: GridRange): { c0: number; c1: number; r0: number; r1: number } {
  return {
    c0: Math.min(range.start.col, range.end.col),
    c1: Math.max(range.start.col, range.end.col),
    r0: Math.min(range.start.row, range.end.row),
    r1: Math.max(range.start.row, range.end.row),
  };
}

/** Whether a cell is inside a range. */
export function rangeContains(range: GridRange, point: GridPoint): boolean {
  const { c0, c1, r0, r1 } = rangeBounds(range);
  return point.col >= c0 && point.col <= c1 && point.row >= r0 && point.row <= r1;
}

/** A block, or null when it is one cell (the active cell alone is no selection). */
export function blockOrNull(range: GridRange): GridRange | null {
  return range.start.col === range.end.col && range.start.row === range.end.row ? null : range;
}

/** The selection, or the active cell as a one-cell range. */
export function selectedRange(state: GridSelectionState): GridRange {
  return state.selection ?? { start: state.active, end: state.active };
}

/** A cell moved into the grid. */
export function clampPoint(point: GridPoint, size: GridSize): GridPoint {
  return {
    col: Math.max(1, Math.min(size.cols, point.col)),
    row: Math.max(1, Math.min(size.rows, point.row)),
  };
}

/** A key as the grid reads it. */
export interface GridKey {
  readonly key: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

/** What a key does to a grid that is not editing a cell. */
export type GridKeyIntent =
  | { readonly type: "select"; readonly state: GridSelectionState }
  | { readonly type: "edit"; readonly initial: string | null }
  | { readonly type: "clear"; readonly selection: GridRange }
  | { readonly type: "delete-image" }
  | { readonly type: "history"; readonly action: "undo" | "redo" };

/** What the grid knows besides its selection when it reads a key. */
export interface GridKeyContext {
  readonly size: GridSize;
  /** Rows a page key moves (the rows the viewport shows, less one). */
  readonly pageRows: number;
  /** Cells and images may change. */
  readonly editable: boolean;
  /** An image is selected (Delete removes it rather than clearing cells). */
  readonly imageSelected: boolean;
}

const STEPS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * What a key pressed in the grid (not in a cell being edited) does:
 * undo/redo, moving or extending the selection, starting an edit, or clearing.
 * Null: the key is not the grid's.
 */
export function gridKeyIntent(
  state: GridSelectionState,
  key: GridKey,
  context: GridKeyContext,
): GridKeyIntent | null {
  const primary = key.ctrl || key.meta;
  const letter = key.key.toLowerCase();
  if (primary && !key.alt && (letter === "z" || letter === "y"))
    return {
      type: "history",
      action: letter === "y" || key.shift ? "redo" : "undo",
    };
  if (key.alt) return null;
  const { size } = context;
  const range = selectedRange(state);
  const page = Math.max(1, context.pageRows);
  // Where a move goes from (the active cell) or an extension from (the
  // selection's moving corner).
  const target = (from: GridPoint): GridPoint | null => {
    const step = propertyAt(STEPS, key.key);
    if (step)
      return primary
        ? edge(from, step, size)
        : { col: from.col + step[0], row: from.row + step[1] };
    switch (key.key) {
      case "Home":
        return primary ? { col: 1, row: 1 } : { col: 1, row: from.row };
      case "End":
        return primary ? { col: size.cols, row: size.rows } : { col: size.cols, row: from.row };
      case "PageUp":
        return { col: from.col, row: from.row - page };
      case "PageDown":
        return { col: from.col, row: from.row + page };
    }
    return null;
  };
  if (key.shift && key.key !== "Tab") {
    const end = target(range.end);
    if (end)
      return {
        type: "select",
        state: {
          active: state.active,
          selection: blockOrNull({ start: range.start, end: clampPoint(end, size) }),
        },
      };
  }
  const moved =
    key.key === "Tab" && !primary
      ? { col: state.active.col + (key.shift ? -1 : 1), row: state.active.row }
      : key.shift
        ? null
        : target(state.active);
  if (moved) return { type: "select", state: { active: clampPoint(moved, size), selection: null } };
  if (primary || !context.editable) return null;
  if (key.key === "Delete" || key.key === "Backspace")
    return context.imageSelected ? { type: "delete-image" } : { type: "clear", selection: range };
  if (key.key === "F2" || key.key === "Enter") return { type: "edit", initial: null };
  if (Array.from(key.key).length === 1) return { type: "edit", initial: key.key };
  return null;
}

// Ctrl+Arrow goes to the grid's edge in that direction.
function edge(from: GridPoint, step: readonly [number, number], size: GridSize): GridPoint {
  return {
    col: step[0] < 0 ? 1 : step[0] > 0 ? size.cols : from.col,
    row: step[1] < 0 ? 1 : step[1] > 0 ? size.rows : from.row,
  };
}

/** What a key does in a cell being edited: commit and move, cancel, or nothing (it types). */
export type GridEditIntent =
  | { readonly type: "commit"; readonly dCol: number; readonly dRow: number }
  | { readonly type: "cancel" };

/** Enter commits and moves down (Shift: up), Tab right (Shift: left); Escape cancels. */
export function gridEditKeyIntent(key: GridKey): GridEditIntent | null {
  if (key.ctrl || key.meta || key.alt) return null;
  if (key.key === "Escape") return { type: "cancel" };
  if (key.key === "Enter") return { type: "commit", dCol: 0, dRow: key.shift ? -1 : 1 };
  if (key.key === "Tab") return { type: "commit", dCol: key.shift ? -1 : 1, dRow: 0 };
  return null;
}

/** A primary press on a cell: Shift extends the selection to it, otherwise it becomes active. */
export function pressCell(
  state: GridSelectionState,
  point: GridPoint,
  shift: boolean,
): GridSelectionState {
  return shift
    ? { active: state.active, selection: blockOrNull({ start: state.active, end: point }) }
    : { active: point, selection: null };
}

/**
 * A secondary press (for a context menu) makes the pressed cell the one the
 * menu acts on, unless it lands inside the selection, which it keeps.
 */
export function secondaryPressCell(
  state: GridSelectionState,
  point: GridPoint,
): GridSelectionState {
  return state.selection && rangeContains(state.selection, point)
    ? state
    : { active: point, selection: null };
}

/** Dragging from a cell selects the block from it to the cell under the pointer. */
export function dragRange(anchor: GridPoint, point: GridPoint): GridRange | null {
  return blockOrNull({ start: anchor, end: point });
}

/**
 * Dragging the fill handle from the active cell selects along one axis only:
 * the one the pointer has moved further along.
 */
export function fillRange(origin: GridPoint, point: GridPoint): GridRange | null {
  const horizontal = Math.abs(point.col - origin.col) >= Math.abs(point.row - origin.row);
  return blockOrNull({
    start: origin,
    end: horizontal ? { col: point.col, row: origin.row } : { col: origin.col, row: point.row },
  });
}

/** A column or row dragged `delta` pixels from `start`, kept above its least size. */
export function resizedSize(axis: "column" | "row", start: number, delta: number): number {
  return Math.max(
    axis === "column" ? SHEET_GRID.minColWidth : SHEET_GRID.minRowHeight,
    start + delta,
  );
}

/** An image rectangle's corners. */
export type ImageCorner = "nw" | "ne" | "sw" | "se";

/**
 * An image rectangle resized by dragging a corner `dx`, `dy`: the opposite
 * corner stays put, neither side shrinks below the least image size, and
 * `keepRatio` (Shift) keeps the starting aspect ratio.
 */
export function resizedImageRect(
  rect: GridRect,
  corner: ImageCorner,
  dx: number,
  dy: number,
  keepRatio: boolean,
): GridRect {
  const min = SHEET_GRID.minImageSize;
  let width = corner.includes("e") ? rect.width + dx : rect.width - dx;
  let height = corner.includes("s") ? rect.height + dy : rect.height - dy;
  width = Math.max(min, width);
  height = Math.max(min, height);
  if (keepRatio) {
    const ratio = rect.width / rect.height;
    if (width / height > ratio) width = height * ratio;
    else height = width / ratio;
  }
  return {
    left: corner.includes("w") ? rect.left + rect.width - width : rect.left,
    top: corner.includes("n") ? rect.top + rect.height - height : rect.top,
    width,
    height,
  };
}
