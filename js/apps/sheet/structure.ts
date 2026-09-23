// Sheet's row/column insert and delete — pure and browser-free, so it is
// bun-tested. One edit moves every piece of the document that is keyed by a
// row or column together: the cells, the formula references inside them, the
// row heights / column widths, and the images anchored to cells.

import { shiftFormulaRefs, type RefShift } from "./formula.ts";
import {
  cellRef,
  colLetter,
  letterCol,
  parseRef,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  type SheetCell,
  type SheetState,
} from "./sheet-model.ts";

export type SheetStructureEdit = RefShift;

export type SheetStructureResult =
  | { readonly ok: true; readonly state: SheetState }
  /** The insert would push a non-empty cell or an image past the last row or
   *  column; nothing changed. */
  | { readonly ok: false; readonly reason: "overflow" };

function limit(axis: RefShift["axis"]): number {
  return axis === "row" ? DEFAULT_ROWS : DEFAULT_COLS;
}

function moveIndex(n: number, edit: RefShift): number | null {
  if (edit.kind === "insert") return n >= edit.at ? n + edit.count : n;
  const last = edit.at + edit.count - 1;
  if (n < edit.at) return n;
  if (n > last) return n - edit.count;
  return null;
}

/** Apply `edit` to `state`, returning a new state (the input is not
 *  mutated). Formula VALUES are left stale; the caller recalcs. */
export function applyStructureEdit(state: SheetState, edit: RefShift): SheetStructureResult {
  const max = limit(edit.axis);
  const cells: Record<string, SheetCell> = {};
  // Every surviving cell's formula is rewritten, moved or not: a cell that
  // stays put can still point at cells that moved.
  for (const [ref, cell] of Object.entries(state.cells)) {
    const p = parseRef(ref);
    if (!p) continue;
    const moved = moveIndex(edit.axis === "row" ? p.row : p.col, edit);
    if (moved == null) continue;
    if (moved > max) return { ok: false, reason: "overflow" };
    const next: SheetCell = { ...cell };
    if (next.f != null) next.f = shiftFormulaRefs(next.f, edit);
    cells[edit.axis === "row" ? cellRef(p.col, moved) : cellRef(moved, p.row)] = next;
  }

  const images: SheetState["images"] = [];
  for (const image of state.images) {
    const coord = edit.axis === "row" ? image.anchor.row : image.anchor.col;
    const moved = moveIndex(coord, edit);
    // An image whose anchor row/column is deleted goes with it, like the cell.
    if (moved == null) continue;
    if (moved > max) return { ok: false, reason: "overflow" };
    images.push({
      ...image,
      anchor: { ...image.anchor, ...(edit.axis === "row" ? { row: moved } : { col: moved }) },
    });
  }

  const cols: Record<string, number> = {};
  const rows: Record<string, number> = {};
  if (edit.axis === "col") {
    for (const [letter, width] of Object.entries(state.cols)) {
      const moved = moveIndex(letterCol(letter), edit);
      if (moved != null && moved <= max) cols[colLetter(moved)] = width;
    }
    Object.assign(rows, state.rows);
  } else {
    for (const [key, height] of Object.entries(state.rows)) {
      const moved = moveIndex(Number(key), edit);
      if (moved != null && moved <= max) rows[String(moved)] = height;
    }
    Object.assign(cols, state.cols);
  }

  return { ok: true, state: { ...state, cells, cols, rows, images } };
}

/** The History panel's name for an edit: "Insert row 3", "Delete columns B–D". */
export function structureEditLabel(edit: RefShift): string {
  const verb = edit.kind === "insert" ? "Insert" : "Delete";
  const name = (n: number) => (edit.axis === "row" ? String(n) : colLetter(n));
  const noun = edit.axis === "row" ? "row" : "column";
  if (edit.count === 1) return `${verb} ${noun} ${name(edit.at)}`;
  return `${verb} ${noun}s ${name(edit.at)}–${name(edit.at + edit.count - 1)}`;
}

export type SheetAxis = RefShift["axis"];
export type SheetStructureKind = RefShift["kind"];

// The four commands, in toolbar order, with the keyboard shortcut each one
// answers to: Ctrl/⌘+Alt+= inserts a row, Ctrl/⌘+Alt+- deletes one, and
// Shift makes either a column.
export const STRUCTURE_COMMANDS: ReadonlyArray<{
  readonly axis: SheetAxis;
  readonly kind: SheetStructureKind;
  readonly icon: string;
  readonly tooltip: string;
  readonly shortcut: string;
}> = [
  { axis: "row", kind: "insert", icon: "add-row", tooltip: "Insert row", shortcut: "Ctrl+Alt+=" },
  {
    axis: "col",
    kind: "insert",
    icon: "add-col",
    tooltip: "Insert column",
    shortcut: "Ctrl+Alt+Shift+=",
  },
  {
    axis: "row",
    kind: "delete",
    icon: "delete-row",
    tooltip: "Delete row",
    shortcut: "Ctrl+Alt+-",
  },
  {
    axis: "col",
    kind: "delete",
    icon: "delete-col",
    tooltip: "Delete column",
    shortcut: "Ctrl+Alt+Shift+-",
  },
];

/** The structure command a key stroke asks for, or null. Matched on the
 *  physical key (`code`) because Alt/Option changes `key` on a Mac. */
export function structureShortcut(key: {
  readonly code: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}): readonly [SheetAxis, SheetStructureKind] | null {
  if (!(key.ctrl || key.meta) || !key.alt) return null;
  const kind = key.code === "Equal" ? "insert" : key.code === "Minus" ? "delete" : null;
  if (!kind) return null;
  return [key.shift ? "col" : "row", kind];
}
