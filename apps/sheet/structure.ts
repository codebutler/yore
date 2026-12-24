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
  // What is beyond already (two people inserted at once) can move back.
  const isOut = (from: number, to: number) => to > max && to > from;
  const cells: Record<string, SheetCell> = {};
  // Every surviving cell's formula is rewritten, moved or not: a cell that
  // stays put can still point at cells that moved.
  for (const [ref, cell] of Object.entries(state.cells)) {
    const p = parseRef(ref);
    if (!p) continue;
    const place = edit.axis === "row" ? p.row : p.col;
    const moved = moveIndex(place, edit);
    if (moved == null) continue;
    if (isOut(place, moved)) return { ok: false, reason: "overflow" };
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
    if (isOut(coord, moved)) return { ok: false, reason: "overflow" };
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
      if (moved != null && !isOut(letterCol(letter), moved)) cols[colLetter(moved)] = width;
    }
    Object.assign(rows, state.rows);
  } else {
    for (const [key, height] of Object.entries(state.rows)) {
      const moved = moveIndex(Number(key), edit);
      if (moved != null && !isOut(Number(key), moved)) rows[String(moved)] = height;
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
// Shift makes either a column. `chord` is the command's chord (hint and
// palette); `code` is the physical key the grid matches, because Alt/Option
// changes the produced character on a Mac and Shift changes `=` to `+`.
export const STRUCTURE_COMMANDS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly axis: SheetAxis;
  readonly kind: SheetStructureKind;
  readonly icon: string;
  readonly chord: string;
  readonly code: "Equal" | "Minus";
}> = [
  {
    id: "sheet.insert-row",
    label: "Insert Row",
    axis: "row",
    kind: "insert",
    icon: "add-row",
    chord: "mod+alt+=",
    code: "Equal",
  },
  {
    id: "sheet.insert-column",
    label: "Insert Column",
    axis: "col",
    kind: "insert",
    icon: "add-col",
    chord: "mod+alt+shift+=",
    code: "Equal",
  },
  {
    id: "sheet.delete-row",
    label: "Delete Row",
    axis: "row",
    kind: "delete",
    icon: "delete-row",
    chord: "mod+alt+-",
    code: "Minus",
  },
  {
    id: "sheet.delete-column",
    label: "Delete Column",
    axis: "col",
    kind: "delete",
    icon: "delete-col",
    chord: "mod+alt+shift+-",
    code: "Minus",
  },
];

/** The structure command a key stroke asks for, or null. Matched on the
 *  physical key (`code`) because Alt/Option changes `key` on a Mac and Shift
 *  changes `=` to `+`, so the command's chord alone cannot name it. */
export function structureShortcut(key: {
  readonly code: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}): (typeof STRUCTURE_COMMANDS)[number] | null {
  if (!(key.ctrl || key.meta) || !key.alt) return null;
  const axis = key.shift ? "col" : "row";
  return STRUCTURE_COMMANDS.find((c) => c.code === key.code && c.axis === axis) ?? null;
}

/** Whether a stroke `structureShortcut` matched while typing is really the
 *  chord rather than a character. On Windows AltGr arrives as Ctrl+Alt, so a
 *  German AltGr+ß (a backslash on Minus) or a French AltGr on Equal/Minus (`}` `]`)
 *  carries the same code and modifiers as a structure chord: in a text field
 *  it must type. ⌘ never types a character, and a stroke that produces one of
 *  the chord's own characters is the chord. */
export function structureStrokeIsChord(key: {
  readonly key: string;
  readonly meta: boolean;
}): boolean {
  return key.meta || ["=", "+", "-", "_"].includes(key.key);
}
