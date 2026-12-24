// sheet-model.ts — Sheet's pure, browser-free logic: the A1 addressing helpers
// (colLetter/letterCol/cellRef/parseRef), the grid/size constants, value
// formatting (formatValue), body normalization (normalizeState/emptyBody), the
// used-range walk + CSV export (usedBounds/toCsv/csvField), and the small
// status/label helpers (summarize/pathLabel). No DOM, no VFS — imported by the
// the Sheet policy driver (sheet-window.ts), the loose formula helper, and
// exercised headless by sheet-model.test.ts. Keep it dependency-free so it loads
// clean under `bun test` (the bun-test leaf rule).

import { propertyAt } from "../../sdk/std/record.ts";

export interface SheetCell {
  f?: string;
  v?: string | number | boolean | null;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  fmt?: "number" | "currency" | "percent";
}

export interface SheetAnchor {
  col: number;
  row: number;
  dx?: number;
  dy?: number;
}

export interface SheetImage {
  id: string;
  kind: string;
  anchor: SheetAnchor;
  w: number;
  h: number;
  // clipart: src/title/clipartId; fancytext: text/styleId.
  [k: string]: unknown;
}

export interface SheetState {
  version: number;
  cells: Record<string, SheetCell>;
  cols: Record<string, number>;
  rows: Record<string, number>;
  images: SheetImage[];
}

// ── Grid + size constants ─────────────────────────────────────────────────
export const DEFAULT_COLS = 26;
export const DEFAULT_ROWS = 100;
/** No sheet is larger, whatever its file or somebody else says: up to ZZZ99999. */
export const MOST_COLS = 18_278;
export const MOST_ROWS = 99_999;
export const DEFAULT_COL_WIDTH = 80;
export const DEFAULT_ROW_HEIGHT = 22;
export const HEADER_COL_WIDTH = 36;
export const MIN_COL_WIDTH = 28;
export const MIN_ROW_HEIGHT = 16;
export const SAVE_DEBOUNCE_MS = 400;
export const UNDO_MAX = 50;

// ── A1 addressing ──────────────────────────────────────────────────────────
export function colLetter(idx: number): string {
  let s = "";
  // Infinity, from a reference with hundreds of digits, has no letters.
  let n = Number.isFinite(idx) ? idx : 0;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function letterCol(letters: string): number {
  let n = 0;
  for (const c of letters.toUpperCase()) {
    if (c < "A" || c > "Z") return 0;
    n = n * 26 + (c.charCodeAt(0) - 64);
  }
  return n;
}

export function cellRef(col: number, row: number): string {
  return colLetter(col) + String(row);
}

export function parseRef(ref: unknown): { col: number; row: number } | null {
  // Spreadsheet addressing deliberately accepts JavaScript string-coercible values.
  // oxlint-disable-next-line typescript/no-base-to-string
  const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(String(ref || "").toUpperCase());
  if (!m) return null;
  const [, columnText, rowText] = m;
  if (!columnText || !rowText) return null;
  const col = letterCol(columnText);
  const row = Number(rowText);
  if (!col || !row) return null;
  return { col, row };
}

// ── Value formatting ───────────────────────────────────────────────────────
// Render `cell.v` for display. Errors and explicit strings pass through
// unchanged; numeric values respect cell.fmt.
export function formatValue(cell: SheetCell): string {
  if (cell.v == null) return "";
  if (typeof cell.v === "string") return cell.v; // including '#...' errors
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  if (typeof cell.v !== "number" || !Number.isFinite(cell.v)) return String(cell.v);
  switch (cell.fmt) {
    case "currency":
      return (
        "$" +
        cell.v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      );
    case "percent":
      return (cell.v * 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + "%";
    case "number":
      return cell.v.toLocaleString(undefined, { maximumFractionDigits: 10 });
  }
  return String(cell.v);
}

// ── Body normalization ─────────────────────────────────────────────────────
export function emptyBody(): SheetState {
  return { version: 1, cells: {}, cols: {}, rows: {}, images: [] };
}

export function emptyBodyJson(): string {
  return JSON.stringify(emptyBody());
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === "object" && !Array.isArray(v);
}

export function normalizeState(s: unknown): SheetState {
  const o = isObject(s) ? s : {};
  return {
    version: 1,
    cells: isObject(o.cells) ? (o.cells as Record<string, SheetCell>) : {},
    cols: isObject(o.cols) ? (o.cols as Record<string, number>) : {},
    rows: isObject(o.rows) ? (o.rows as Record<string, number>) : {},
    images: Array.isArray(o.images) ? (o.images as SheetImage[]) : [],
  };
}

// ── Used range + CSV export ────────────────────────────────────────────────
// Used-cell bounding box (1-based max col/row), {0,0} for an empty sheet.
export function usedBounds(state: SheetState): { maxCol: number; maxRow: number } {
  let maxCol = 0;
  let maxRow = 0;
  for (const ref of Object.keys(state.cells)) {
    const p = parseRef(ref);
    if (!p) continue;
    if (p.col > maxCol) maxCol = p.col;
    if (p.row > maxRow) maxRow = p.row;
  }
  return { maxCol, maxRow };
}

export function csvField(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  // CSV preserves the existing string coercion of non-scalar cell values.
  // oxlint-disable-next-line typescript/no-base-to-string
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

// CSV string — raw values only, no formulas/formats/images. Walks the used
// bounding box with RFC 4180 quoting. Empty sheets yield one blank line so the
// file isn't zero bytes.
export function toCsv(state: SheetState): string {
  const { maxCol, maxRow } = usedBounds(state);
  if (maxCol === 0 || maxRow === 0) return "\n";
  const rows: string[] = [];
  for (let r = 1; r <= maxRow; r++) {
    const row: string[] = [];
    for (let c = 1; c <= maxCol; c++) {
      const cell = propertyAt(state.cells, cellRef(c, r));
      row.push(cell == null ? "" : csvField(cell.v));
    }
    rows.push(row.join(","));
  }
  return rows.join("\n") + "\n";
}

// ── Status / labels ────────────────────────────────────────────────────────
export function summarize(state: SheetState): string {
  const n = Object.keys(state.cells).length;
  const imgs = state.images.length;
  const parts: string[] = [];
  parts.push(n === 1 ? "1 cell" : String(n) + " cells");
  if (imgs > 0) parts.push(imgs === 1 ? "1 image" : String(imgs) + " images");
  return parts.join(" • ");
}

export function pathLabel(path: string | null | undefined): string {
  if (!path) return "Sheet";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Sheet";
}
