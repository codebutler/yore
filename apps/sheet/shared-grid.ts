// A sheet as people share it: a cell belongs to a row and a column by their
// ids, not by its place. So whoever inserts or deletes a row changes no cell,
// and what somebody else writes at the same moment stays in the row it was
// written in.
//
// - The references of a formula and the place of a picture are ids too.
// - A row that was there when sharing began has its number then as its id, for
//   as many rows as anybody needs. An inserted one is shared with the row that
//   it is before.
// - A deleted row stays, marked as gone: a range that ended there ends at the
//   next row that is left.
//
// Pure (no DOM, no shared document), so it runs under `bun test`.

import type { ModelPart, UnitMap } from "../../sdk/net/yorelink/collab.ts";
import { isRecord } from "../../sdk/std/record.ts";
import { formulaPieces, type FormulaRef, type RefShift } from "./formula.ts";
import {
  cellRef,
  colLetter,
  DEFAULT_COLS,
  DEFAULT_ROWS,
  letterCol,
  parseRef,
} from "./sheet-model.ts";

/** More rows than any sheet has. What a guest says of others is not read. */
const MOST = 100_000;

/** The number in an id: the first row's is 1, and an inserted row is
 *  `n3-1f0c…`, the third. 0 when it is no id. Ids come from other people, so
 *  this is the only way from one to a number. */
function numberOf(id: string): number {
  const number = Number(
    /^(?:n([1-9]\d{0,5})-[\da-f]{8}|([1-9]\d{0,5}))$/.exec(id)?.slice(1).join(""),
  );
  return number <= MOST ? number : 0;
}
const isInserted = (id: string): boolean => id.startsWith("n");

/** All rows, or all columns, in order. Places count from 1, without the lines
 *  that are gone or left out. */
export class Lines {
  /** Those that are gone too, up to the last one that is anything special. */
  readonly #order: string[] = [];
  readonly #indexes = new Map<string, number>();
  readonly #shown: string[] = [];
  readonly #places = new Map<string, number>();
  readonly #last: number;

  constructor(
    /** What is inserted, by the number of the row that it is before. */
    readonly inserted: ReadonlyMap<number, readonly string[]> = new Map(),
    readonly gone: ReadonlySet<string> = new Set(),
    readonly leftOut: ReadonlySet<string> = new Set(),
  ) {
    this.#last = Math.max(
      0,
      ...inserted.keys(),
      ...[...gone].map((id) => (isInserted(id) ? 0 : numberOf(id))),
    );
    for (let number = 1; number <= this.#last; number++)
      for (const id of [...(inserted.get(number) ?? []), String(number)]) {
        this.#indexes.set(id, this.#order.push(id) - 1);
        if (!gone.has(id) && !leftOut.has(id)) this.#places.set(id, this.#shown.push(id));
      }
  }

  at(place: number): string {
    return this.#shown[place - 1] ?? String(this.#last + place - this.#shown.length);
  }

  /** Null when it is not shown. */
  place(id: string): number | null {
    const place = this.#places.get(id);
    if (place !== undefined) return place;
    const number = numberOf(id);
    if (this.#indexes.has(id) || isInserted(id) || number <= this.#last) return null;
    return this.#shown.length + number - this.#last;
  }

  /** The place, or that of the next one that is shown in this direction. */
  near(id: string, step: 1 | -1): number | null {
    const place = this.place(id);
    if (place !== null) return place;
    let index = this.#indexes.get(id);
    if (index === undefined) return null;
    while ((index += step) >= 0 && index < this.#order.length) {
      const next = this.#places.get(this.#order[index] ?? "");
      if (next !== undefined) return next;
    }
    return step > 0 ? this.#shown.length + 1 : 0;
  }

  /** Where a range from `one` to `other` is by now, in the order it was
   *  written in, or null when nothing of it is left. */
  range(one: string, other: string): [number, number] | null {
    const index = (id: string) => this.#indexes.get(id) ?? this.#order.length + numberOf(id);
    const isReversed = index(one) > index(other);
    const from = this.near(isReversed ? other : one, 1);
    const to = this.near(isReversed ? one : other, -1);
    if (from === null || to === null || from > to) return null;
    return isReversed ? [to, from] : [from, to];
  }

  edited({ kind, at, count }: RefShift): Lines {
    if (kind === "delete") {
      const deleted = Array.from({ length: count }, (_, index) => this.at(at + index));
      return new Lines(this.inserted, new Set([...this.gone, ...deleted]), this.leftOut);
    }
    const all = [...this.inserted.values()].flat();
    const newest = Math.max(0, ...all.map(numberOf));
    const made = Array.from(
      { length: count },
      (_, index) => `n${Math.min(MOST, newest + index + 1)}-${crypto.randomUUID().slice(0, 8)}`,
    );
    // The row that is there now, or the first behind it that was not inserted.
    const next = this.at(at);
    const gap = [...this.inserted].find(([, ids]) => ids.includes(next))?.[0] ?? numberOf(next);
    const there = this.inserted.get(gap) ?? [];
    const index = isInserted(next) ? there.indexOf(next) : there.length;
    const inserted = new Map(this.inserted);
    inserted.set(gap, [...there.slice(0, index), ...made, ...there.slice(index)]);
    return new Lines(inserted, this.gone, this.leftOut);
  }

  /** The same with room for all that is `used` in `size` lines. When several
   *  people insert at once, what is last can move out of the sheet: then the
   *  newest inserted lines that are still empty are left out. */
  fitting(used: ReadonlySet<string>, size: number): Lines {
    const last = Math.max(0, ...[...used].map((id) => this.place(id) ?? 0));
    const spare = [...this.#places]
      .filter(([id, place]) => isInserted(id) && !used.has(id) && place < last)
      .map(([id]) => id)
      .sort((a, b) => numberOf(b) - numberOf(a) || (a < b ? 1 : -1))
      .slice(0, Math.max(0, last - size));
    return spare.length ? new Lines(this.inserted, this.gone, new Set(spare)) : this;
  }
}

/** A formula in pieces: its text, and each reference as `[$, column, $, row]`,
 *  by ids. A fifth entry says that it was written in small letters. */
type SharedRef = [string, string, string, string, 1?];
type SharedFormula = (string | SharedRef)[];

export interface Grid {
  readonly rows: Lines;
  readonly cols: Lines;
  /** The cells as they are shared: `row/column` by ids. */
  readonly cells: UnitMap;
}

export const newGrid = (): Grid => ({ rows: new Lines(), cols: new Lines(), cells: {} });

/** A sheet as its window and its file have it. */
export interface PlacedSheet {
  cells: UnitMap;
  cols: UnitMap;
  rows: UnitMap;
  images: unknown[];
}

function writeRef(
  { colMark, rowMark, isLower }: Pick<FormulaRef, "colMark" | "rowMark" | "isLower">,
  col: number,
  row: number,
): string {
  const letters = colLetter(col);
  return `${colMark}${isLower ? letters.toLowerCase() : letters}${rowMark}${row}`;
}

function sharedFormula(source: string, { rows, cols }: Grid): SharedFormula {
  return formulaPieces(source).map((piece) => {
    if (typeof piece === "string") return piece;
    const { colMark, col, rowMark, row, isLower } = piece;
    const [column, line] = [cols.at(col), rows.at(row)];
    // Far outside of every sheet it is text.
    if (!numberOf(column) || !numberOf(line)) return writeRef(piece, col, row);
    return isLower ? [colMark, column, rowMark, line, 1] : [colMark, column, rowMark, line];
  });
}

function placedFormula(formula: SharedFormula, { rows, cols }: Grid): string {
  const write = ([colMark, , rowMark, , isLower]: SharedRef, col: number, row: number) =>
    writeRef({ colMark, rowMark, isLower: Boolean(isLower) }, col, row);
  let text = "";
  for (let index = 0; index < formula.length; index++) {
    const piece = formula[index] ?? "";
    const [colon, end] = formula.slice(index + 1, index + 3);
    if (typeof piece === "string") text += piece;
    else if (typeof colon === "string" && colon.trim() === ":" && Array.isArray(end)) {
      const col = cols.range(piece[1], end[1]);
      const row = rows.range(piece[3], end[3]);
      text +=
        col && row ? write(piece, col[0], row[0]) + colon + write(end, col[1], row[1]) : "#REF!";
      index += 2;
    } else {
      const [col, row] = [cols.place(piece[1]), rows.place(piece[3])];
      text += col !== null && row !== null ? write(piece, col, row) : "#REF!";
    }
  }
  return text;
}

const isFormula = (value: unknown): value is SharedFormula =>
  Array.isArray(value) &&
  value.every(
    (piece: unknown) =>
      typeof piece === "string" ||
      (Array.isArray(piece) &&
        [0, 1, 2, 3].every((part) => typeof (piece as unknown[])[part] === "string")),
  );

/** The rows, or the columns, as parts: their sizes, those that are gone, and
 *  each that was inserted. */
function partsOfLines(kind: "rows" | "cols", lines: Lines, sizes: UnitMap): ModelPart[] {
  const placeOf = kind === "rows" ? Number : letterCol;
  const ofSizes: Record<string, unknown> = {};
  for (const [key, size] of Object.entries(sizes)) {
    const place = placeOf(key);
    if (Number.isInteger(place) && place > 0) ofSizes[lines.at(place)] = size;
  }
  return [
    { path: [kind], fields: ofSizes },
    { path: [kind, "gone"], fields: Object.fromEntries([...lines.gone].map((id) => [id, true])) },
    ...[...lines.inserted].flatMap(([gap, ids]) =>
      ids.map((id) => ({ path: [kind, "new", String(gap), id], fields: {} })),
    ),
  ];
}

function linesOfParts(kind: "rows" | "cols", parts: readonly ModelPart[]): Lines {
  const inserted = new Map<number, string[]>();
  const gone = new Set<string>();
  for (const { path, fields } of parts) {
    const [of, what, before, id] = path;
    if (of !== kind) continue;
    if (what === "gone") for (const line of Object.keys(fields)) if (numberOf(line)) gone.add(line);
    if (what !== "new" || !before || isInserted(before) || !id || !isInserted(id)) continue;
    const gap = numberOf(before);
    if (gap && numberOf(id)) inserted.set(gap, [...(inserted.get(gap) ?? []), id]);
  }
  return new Lines(inserted, gone);
}

/** The place of a picture, in either form. */
function anchorOf(image: unknown): Record<string, unknown> | null {
  return isRecord(image) && isRecord(image.anchor) ? image.anchor : null;
}

/** A sheet as it is shared. A formula that reads as the shared one does is the
 *  shared one still, which knows of the rows that are gone. */
export function toShared(
  sheet: PlacedSheet,
  grid: Grid,
): { cells: UnitMap; lines: ModelPart[]; images: unknown[] } {
  const cells: UnitMap = {};
  for (const [ref, cell] of Object.entries(sheet.cells)) {
    const at = parseRef(ref);
    const [row, col] = at ? [grid.rows.at(at.row), grid.cols.at(at.col)] : ["", ""];
    // A file made by hand can have anything there.
    if (!at || !numberOf(row) || !numberOf(col) || cellRef(at.col, at.row) !== ref) {
      cells[ref] = cell;
      continue;
    }
    const key = `${row}/${col}`;
    if (!isRecord(cell) || typeof cell.f !== "string") {
      cells[key] = cell;
      continue;
    }
    // Everybody works out the value: it is no change of the cell.
    const { v: _value, ...rest } = cell;
    const known = grid.cells[key];
    const isKnown =
      isRecord(known) && isFormula(known.f) && placedFormula(known.f, grid) === cell.f;
    cells[key] = { ...rest, f: isKnown ? known.f : sharedFormula(cell.f, grid) };
  }
  const images = sheet.images.map((image) => {
    const anchor = anchorOf(image);
    if (typeof anchor?.col !== "number" || typeof anchor.row !== "number") return image;
    const [col, row] = [grid.cols.at(anchor.col), grid.rows.at(anchor.row)];
    return { ...(image as object), anchor: { ...anchor, col, row } };
  });
  const lines = [
    ...partsOfLines("rows", grid.rows, sheet.rows),
    ...partsOfLines("cols", grid.cols, sheet.cols),
  ];
  return { cells, lines, images };
}

/** The sheet that is shared, with everything in its place. What was in a row or
 *  a column that is gone is not in it. */
export function fromShared(
  parts: readonly ModelPart[],
  cells: UnitMap,
  images: readonly unknown[],
): { grid: Grid; sheet: PlacedSheet } {
  const all = { rows: linesOfParts("rows", parts), cols: linesOfParts("cols", parts) };
  const used = { rows: new Set<string>(), cols: new Set<string>() };
  const use = (row: unknown, col: unknown) => {
    if (typeof row !== "string" || typeof col !== "string") return;
    if (all.rows.place(row) === null || all.cols.place(col) === null) return;
    used.rows.add(row);
    used.cols.add(col);
  };
  for (const key of Object.keys(cells)) {
    const [row, col] = key.split("/");
    use(row, col);
  }
  for (const image of images) use(anchorOf(image)?.row, anchorOf(image)?.col);
  const grid: Grid = {
    rows: all.rows.fitting(used.rows, DEFAULT_ROWS),
    cols: all.cols.fitting(used.cols, DEFAULT_COLS),
    cells,
  };

  const sheet: PlacedSheet = { cells: {}, cols: {}, rows: {}, images: [] };
  for (const [key, cell] of Object.entries(cells)) {
    const [row = "", col] = key.split("/");
    if (col === undefined) {
      sheet.cells[key] = cell;
      continue;
    }
    const [atRow, atCol] = [grid.rows.place(row), grid.cols.place(col)];
    if (atRow === null || atCol === null) continue;
    sheet.cells[cellRef(atCol, atRow)] =
      isRecord(cell) && isFormula(cell.f) ? { ...cell, f: placedFormula(cell.f, grid) } : cell;
  }
  for (const { path, fields } of parts) {
    const [kind] = path;
    if (path.length > 1 || (kind !== "rows" && kind !== "cols")) continue;
    for (const [id, size] of Object.entries(fields)) {
      const place = grid[kind].place(id);
      if (place !== null) sheet[kind][kind === "rows" ? String(place) : colLetter(place)] = size;
    }
  }
  for (const image of images) {
    const anchor = anchorOf(image);
    // What several people send can come in the wrong order: a picture waits
    // until its new place or size is there.
    if (typeof anchor?.col !== "string" || typeof anchor.row !== "string") continue;
    const { w, h } = image as { w?: unknown; h?: unknown };
    if (typeof w !== "number" || typeof h !== "number") continue;
    const [col, row] = [grid.cols.place(anchor.col), grid.rows.place(anchor.row)];
    if (col !== null && row !== null)
      sheet.images.push({ ...(image as object), anchor: { ...anchor, col, row } });
  }
  return { grid, sheet };
}
