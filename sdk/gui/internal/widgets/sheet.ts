// Spreadsheet widget (#1514).
//
// A grid of ordinary retained widgets: the visible cells are pooled `Text`s,
// the headers are `Text`s in strips that follow the scroll, the selection is
// a few `Box`es, images are `Image`s and the cell editor is an `Input` (so it
// edits through the shared text-editing session on every renderer). What the
// grid does — geometry, navigation, selection, fill, resize — is the pure
// model in `../sheet-grid.ts`. Formula policy stays with the program: the
// sheet shows a document and reports what the user does.

import { requiredValue } from "../invariant.ts";
import type { WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { Color } from "../../../std/color.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Style } from "../style.ts";
import {
  SHEET_GRID,
  anchorPoint,
  cellAt,
  cellRect,
  columnLetter,
  dragRange,
  fillRange,
  gridAxes,
  gridEditKeyIntent,
  gridKeyIntent,
  gridSize,
  pointAnchor,
  pressCell,
  rangeRect,
  resizedImageRect,
  resizedSize,
  secondaryPressCell,
  type GridKey,
  type GridRect,
  type ImageCorner,
} from "../sheet-grid.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Image } from "./image.ts";
import { Input } from "./input.ts";
import { ScrollView } from "./scroll-view.ts";
import { Text } from "./text.ts";
import { type PointerSample, Widget } from "./widget.ts";
import { propertyAt } from "../../../std/record.ts";
import { Listeners } from "../listeners.ts";

/** What a cell shows: text, a number, a truth value, or nothing. */
export type SheetCellValue = string | number | boolean | null;

/** One cell: its formula or value and its look. */
export interface SheetCell {
  /** The cell's formula as typed (`=A1+B1`), if it has one. */
  readonly f?: string;
  /** The value the cell shows (a formula's result, or what was typed). */
  readonly v?: SheetCellValue;
  /** The cell's text is bold. */
  readonly bold?: boolean;
  /** The cell's text is italic. */
  readonly italic?: boolean;
  /** How the cell's text is aligned: "left", "center" or "right". */
  readonly align?: "left" | "center" | "right";
  /** How a number shows: "number", "currency" or "percent". */
  readonly fmt?: "number" | "currency" | "percent";
}

/** A cell coordinate, optionally with a pixel offset for an anchored image. */
export interface SheetPosition {
  /** The column, from 1 (A). */
  readonly col: number;
  /** The row, from 1. */
  readonly row: number;
  /** An image's offset into the cell, across, in pixels. */
  readonly dx?: number;
  /** An image's offset into the cell, down, in pixels. */
  readonly dy?: number;
}

/** A block of cells, from one corner to the opposite one. */
export interface SheetSelection {
  /** Where the selection started (the anchor). */
  readonly start: SheetPosition;
  /** Where it ends (the active cell's corner). */
  readonly end: SheetPosition;
}

/** An image floating over the cells: a picture by address, or a drawing's SVG markup. */
export type SheetImage =
  | {
      /** The image's id (its actions name it). */
      readonly id: string;
      /** "image" (a picture by address) or "markup" (drawn from SVG markup). */
      readonly kind: "image";
      /** The cell its top-left corner is pinned to, and the offset into it. */
      readonly anchor: SheetPosition;
      /** The image's width, in pixels. */
      readonly w: number;
      /** The image's height, in pixels. */
      readonly h: number;
      /** A picture's address. */
      readonly src: string;
      /** A picture's description, for screen readers. */
      readonly alt: string;
    }
  | {
      readonly id: string;
      readonly kind: "markup";
      readonly anchor: SheetPosition;
      readonly w: number;
      readonly h: number;
      /** A drawing's SVG markup. */
      readonly markup: string;
    };

/** A spreadsheet: its cells by address, its column widths and row heights, and its images. */
export interface SheetDocument {
  /** The document format's version (1). */
  readonly version: number;
  /** The cells that have something in them, by address ("A1"). */
  readonly cells: Readonly<Record<string, SheetCell>>;
  /** Column widths in pixels, by column letter ("A"); others are the default. */
  readonly cols: Readonly<Record<string, number>>;
  /** Row heights in pixels, by row number; others are the default. */
  readonly rows: Readonly<Record<string, number>>;
  /** Images floating over the cells. */
  readonly images: readonly SheetImage[];
}

/** Undo or redo, asked for with its key in the sheet. */
export type SheetHistoryAction = "undo" | "redo";

/** The active cell or the selection moved. */
export interface SheetSelectionChange {
  /** The active cell. */
  readonly active: SheetPosition;
  /** The selected block, or null for just the active cell. */
  readonly selection: SheetSelection | null;
}

/** A cell was edited. */
export interface SheetCellCommit {
  /** The cell. */
  readonly position: SheetPosition;
  /** Raw editor text; formula parsing and value coercion belong to the app. */
  readonly text: string;
}

/** A column or row was dragged to a new size. */
export interface SheetResize {
  /** "column" or "row". */
  readonly axis: "column" | "row";
  /** Its number, from 1. */
  readonly index: number;
  /** Its new size, in pixels. */
  readonly size: number;
}

/** The selected cells were cleared (Delete). */
export interface SheetClear {
  /** The cells to clear. */
  readonly selection: SheetSelection;
}

/** The fill handle was dragged: copy the source cell across the selection. */
export interface SheetFill {
  /** The cell to copy (and continue a series from). */
  readonly origin: SheetPosition;
  /** The cells to fill. */
  readonly selection: SheetSelection;
}

/** The user did something to an image: selected, moved, resized, deleted, or asked to edit it. */
export type SheetImageAction =
  | {
      /** "select", "move", "resize", "delete" or "edit-request". */
      readonly type: "select";
      /** The image (null: a select that selected none). */
      readonly imageId: string | null;
    }
  | {
      readonly type: "move";
      readonly imageId: string;
      /** A move's or resize's new anchor. */
      readonly anchor: SheetPosition;
    }
  | {
      readonly type: "resize";
      readonly imageId: string;
      readonly anchor: SheetPosition;
      /** A resize's new width. */
      readonly w: number;
      /** A resize's new height. */
      readonly h: number;
    }
  | { readonly type: "delete"; readonly imageId: string }
  | { readonly type: "edit-request"; readonly imageId: string };

/** Undo or redo was asked for with its key in the sheet. */
export interface SheetHistoryRequest {
  /** "undo" or "redo". */
  readonly action: SheetHistoryAction;
  /**
   * The program did it.
   *
   * @wren-local
   */
  preventDefault(): void;
}

const EMPTY_DOCUMENT: SheetDocument = {
  version: 1,
  cells: {},
  cols: {},
  rows: {},
  images: [],
};

// Cells drawn beyond the viewport on each side, so a small scroll shows
// cells that are already there.
const OVERSCAN = 2;
// The viewport assumed until the scroller has been measured.
const FALLBACK_VIEWPORT = { width: 1200, height: 800 };
const GRID_LINE = Color.accent.withOpacity(0.15);
const HEADER_LINE = Color.accent.withOpacity(0.3);
const HEADER_FILL = Color.accent.withOpacity(0.08);
const CORNERS: readonly ImageCorner[] = ["nw", "ne", "sw", "se"];

function copyPosition(position: SheetPosition): SheetPosition {
  return {
    col: position.col,
    row: position.row,
    ...(position.dx === undefined ? {} : { dx: position.dx }),
    ...(position.dy === undefined ? {} : { dy: position.dy }),
  };
}

function copySelection(selection: SheetSelection | null): SheetSelection | null {
  return selection
    ? { start: copyPosition(selection.start), end: copyPosition(selection.end) }
    : null;
}

function copyDocument(document: SheetDocument): SheetDocument {
  return {
    version: document.version,
    cells: Object.fromEntries(
      Object.entries(document.cells).map(([address, cell]) => [address, { ...cell }]),
    ),
    cols: { ...document.cols },
    rows: { ...document.rows },
    images: document.images.map((image) => ({ ...image, anchor: copyPosition(image.anchor) })),
  };
}

/** What a cell holds as it is edited: its formula, else its value. */
function editText(cell: SheetCell | undefined): string {
  if (!cell) return "";
  if (cell.f != null) return cell.f;
  if (cell.v == null) return "";
  if (typeof cell.v === "boolean") return cell.v ? "TRUE" : "FALSE";
  return String(cell.v);
}

/** What a cell shows: its value, a number in its format. */
function displayText(cell: SheetCell | undefined): string {
  if (!cell || cell.v == null) return "";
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
    default:
      return String(cell.v);
  }
}

function imageSource(image: SheetImage): string {
  return image.kind === "image"
    ? image.src
    : `data:image/svg+xml,${encodeURIComponent(image.markup)}`;
}

const sameRect = (a: GridRect | null, b: GridRect) =>
  !!a && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** A pooled cell: its widget and what it last showed, so a repaint sets only what changed. */
interface CellView {
  readonly text: Text;
  key: string;
  shown: string;
  look: string;
  rect: GridRect | null;
}

/** A pooled header: its label widget, its resize grip, and what it shows. */
interface HeaderView {
  readonly label: Text;
  readonly grip: Box;
  index: number;
  rect: GridRect | null;
}

/** An image on the sheet: its picture and its document record. */
interface ImageView {
  readonly picture: Image;
  record: SheetImage;
  source: string;
  alt: string;
}

type Gesture =
  | { readonly type: "range"; readonly pointerId: number; readonly anchor: SheetPosition }
  | { readonly type: "fill"; readonly pointerId: number; readonly origin: SheetPosition }
  | {
      readonly type: "resize";
      readonly pointerId: number;
      readonly axis: "column" | "row";
      readonly index: number;
      readonly start: number;
      readonly from: number;
      size: number;
    }
  | {
      readonly type: "image";
      readonly pointerId: number;
      readonly id: string;
      readonly corner: ImageCorner | null;
      readonly start: GridRect;
      readonly x: number;
      readonly y: number;
      rect: GridRect;
    };

/**
 * A spreadsheet grid: cells with values and formulas, sized columns and rows,
 * and images floating over them. The sheet shows a document and reports what
 * the user does — an edited cell, a moved selection, a fill drag, a cleared
 * block, an image moved — and the program decides what each means: it
 * computes formulas and writes the document back. Sheet (the app) is built
 * on it.
 *
 * @example
 * ```wren
 * import "gui/sheet" for Sheet
 * var grid = Sheet.new()
 * grid.editable = true
 * grid.document = {"version": 1, "cols": {}, "rows": {}, "images": [],
 *   "cells": {"A1": {"v": "Total"}, "B1": {"v": 42, "bold": true}}}
 * grid.onCellCommit {|e| System.print("%(e.position.col),%(e.position.row): %(e.text)") }
 * ```
 *
 * @wren-control icon=calculator size=360x220 min=80x60 event=CellCommit
 * @wren-category Tables
 */
export class Sheet extends Widget {
  #document: SheetDocument;
  #active: SheetPosition = { col: 1, row: 1 };
  #selection: SheetSelection | null = null;
  #selectedImageId: string | null = null;
  #editable = false;
  #axes = gridAxes({}, {});
  #scroll = { left: 0, top: 0 };
  #viewport: { width: number; height: number } = FALLBACK_VIEWPORT;
  #editing: SheetPosition | null = null;
  /** What the cell had when its edit began. */
  #textBefore = "";
  #gesture: Gesture | null = null;

  readonly #selectionHandlers = new Listeners<(change: SheetSelectionChange) => void>();
  readonly #commitHandlers = new Listeners<(commit: SheetCellCommit) => void>();
  readonly #resizeHandlers = new Listeners<(resize: SheetResize) => void>();
  readonly #imageHandlers = new Listeners<(action: SheetImageAction) => void>();
  readonly #clearHandlers = new Listeners<(clear: SheetClear) => void>();
  readonly #fillHandlers = new Listeners<(fill: SheetFill) => void>();
  readonly #historyHandlers = new Listeners<(request: SheetHistoryRequest) => void>();

  readonly #columnStrip: Box;
  readonly #columnHeaders: Box;
  readonly #rowStrip: Box;
  readonly #rowHeaders: Box;
  readonly #scroller: ScrollView;
  readonly #content: Box;
  readonly #cellLayer: Box;
  readonly #rangeFill: Box;
  readonly #activeFill: Box;
  readonly #activeOutline: Box;
  readonly #fillHandle: Box;
  readonly #imageLayer: Box;
  readonly #imageFrame: Box;
  readonly #imageHandles: Box[];
  readonly #imageTools: Box;
  readonly #imageEdit: Button;
  readonly #editor: Input;
  readonly #cells: CellView[] = [];
  readonly #columns: HeaderView[] = [];
  readonly #rows: HeaderView[] = [];
  readonly #images = new Map<string, ImageView>();

  /** A sheet showing a document (an empty one if none is given). */
  constructor(document: SheetDocument = EMPTY_DOCUMENT) {
    super("box");
    this.#document = copyDocument(document);
    this.#measureGrid();
    const { headerWidth, headerHeight } = SHEET_GRID;
    const corner = new Box()
      .w(headerWidth)
      .h(headerHeight)
      .flexNone()
      .background(HEADER_FILL)
      .borderRight(HEADER_LINE, 1)
      .borderBottom(HEADER_LINE, 1);
    this.#columnHeaders = new Box().absolute().move(0, 0, 0, headerHeight);
    this.#columnStrip = new Box()
      .relative()
      .grow()
      .minW(0)
      .h(headerHeight)
      .clip()
      .child(this.#columnHeaders);
    this.#rowHeaders = new Box().absolute().move(0, 0, headerWidth, 0);
    this.#rowStrip = new Box()
      .relative()
      .w(headerWidth)
      .flexNone()
      .minH(0)
      .clip()
      .child(this.#rowHeaders);

    this.#cellLayer = new Box().absolute().move(0, 0).noPointer();
    this.#rangeFill = new Box()
      .absolute()
      .noPointer()
      .background(Color.accent.withOpacity(0.12))
      .hidden();
    this.#activeFill = new Box().absolute().noPointer().background(Color.window).hidden();
    this.#activeOutline = new Box().absolute().noPointer().border(Color.accent, 2);
    this.#fillHandle = new Box()
      .absolute()
      .w(8)
      .h(8)
      .background(Color.accent)
      .border(Color.window, 1)
      .cursor("crosshair")
      .ownsTouch()
      .onPointer((event) => this.#fillPointer(event));
    this.#imageLayer = new Box().absolute().move(0, 0);
    this.#imageFrame = new Box()
      .absolute()
      .noPointer()
      .outline(Color.accent, 2, 2, "dashed")
      .hidden();
    this.#imageHandles = CORNERS.map((corner) =>
      new Box()
        .absolute()
        .w(8)
        .h(8)
        .background(Color.window)
        .border(Color.accent, 1)
        .cursor(corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize")
        .ownsTouch()
        .hidden()
        .onPointer((event) => this.#imagePointer(event, this.#selectedImageId, corner)),
    );
    const imageButton = (label: string, icon: string, run: () => void) =>
      new Button(label)
        .look("icon")
        .icon(icon)
        .tooltip(label)
        .w(26)
        .h(22)
        .onClick(() => {
          run();
          return { type: "consume" };
        });
    this.#imageEdit = imageButton("Edit", "pencil", () => {
      if (this.#selectedImageId)
        this.#emitImage({ type: "edit-request", imageId: this.#selectedImageId });
    });
    this.#imageTools = new Box()
      .absolute()
      .flexRow()
      .gap(2)
      .p(2)
      .background(Color.window)
      .border(Color.accent.withOpacity(0.5), 1)
      .hidden()
      .children([
        this.#imageEdit,
        imageButton("Delete", "trash", () => {
          if (this.#selectedImageId)
            this.#emitImage({ type: "delete", imageId: this.#selectedImageId });
        }),
      ]);
    this.#editor = new Input({ bare: true })
      .absolute()
      .size(12)
      .padX(5)
      .padY(0)
      .background(Color.window)
      .border(Color.accent, 2)
      .spellcheck(false)
      .autocomplete("off")
      .hidden();
    this.#editor.onBlurValue(() => {
      this.#commitEdit(0, 0, false);
    });

    this.#content = new Box()
      .relative()
      .flexNone()
      .background(Color.window)
      .cursor("cell")
      .noSelect()
      .ownsTouch()
      .children([
        this.#rangeFill,
        this.#activeFill,
        this.#cellLayer,
        this.#activeOutline,
        this.#fillHandle,
        this.#imageLayer,
        this.#imageFrame,
        ...this.#imageHandles,
        this.#imageTools,
        this.#editor,
      ])
      .onPointer((event) => this.#cellPointer(event))
      .onDoubleClick((sample) => {
        if (!this.#editable) return;
        const point = cellAt(this.#axes, sample.x - sample.left, sample.y - sample.top);
        this.#beginEdit(point, null);
        sample.consume();
      });
    this.#scroller = new ScrollView()
      .scrollX()
      .grow()
      .minW(0)
      .minH(0)
      .child(this.#content)
      .onScroll((sample) => {
        if (sample.left === this.#scroll.left && sample.top === this.#scroll.top) return;
        this.#scroll = { left: sample.left, top: sample.top };
        this.#renderWindow();
      })
      .onResize((sample) => {
        if (sample.id !== this.#scroller.id || sample.width <= 0 || sample.height <= 0) return;
        if (sample.width === this.#viewport.width && sample.height === this.#viewport.height)
          return;
        this.#viewport = { width: sample.width, height: sample.height };
        this.#renderWindow();
      });

    this.flexCol()
      .grow()
      .minW(0)
      .minH(0)
      .clip()
      .background(Color.window)
      .size(12)
      .tabKey("input")
      .focusStop()
      .paintState("focus", new Style().focusRing())
      .children([
        new Box().flexRow().flexNone().children([corner, this.#columnStrip]),
        new Box()
          .flexRow()
          .items("stretch")
          .grow()
          .minH(0)
          .children([this.#rowStrip, this.#scroller]),
      ])
      .onKeyEvent((event) => this.#key(event));
    widgetKernel(this).semantics({ role: "grid", focusable: true });
    this.#render();
  }

  /** Shows a document: its cells, column widths, row heights and images. */
  document(document: SheetDocument): this {
    this.#document = copyDocument(document);
    this.#measureGrid();
    this.#render();
    // What the user is typing stays, whatever somebody else changed.
    if (this.#editing) this.#placeEditor(this.#editing);
    return this;
  }

  /** The document showing. */
  getDocument(): SheetDocument {
    return this.#document;
  }

  /** Moves the active cell. */
  activeCell(position: SheetPosition): this {
    this.#active = copyPosition(position);
    if (position.col > this.#axes.cols.count || position.row > this.#axes.rows.count) {
      this.#measureGrid();
      this.#render();
    }
    const { col, row } = position;
    if (this.#editing && (this.#editing.col !== col || this.#editing.row !== row)) {
      // The cell that is edited is the active one, so what is typed goes along.
      this.#editing = { col, row };
      this.#placeEditor(position);
      this.#reveal(position);
    }
    this.#renderSelection();
    return this;
  }

  /** The active cell. */
  getActiveCell(): SheetPosition {
    return this.#active;
  }

  /** Selects a block of cells (null: just the active cell). */
  selection(selection: SheetSelection | null): this {
    this.#selection = copySelection(selection);
    this.#renderSelection();
    return this;
  }

  /** The selected block, or null. */
  getSelection(): SheetSelection | null {
    return this.#selection;
  }

  /** Selects an image by id (null: none). */
  selectedImage(imageId: string | null): this {
    this.#selectedImageId = imageId;
    this.#renderImageSelection();
    return this;
  }

  /** The selected image's id, or null. */
  getSelectedImage(): string | null {
    return this.#selectedImageId;
  }

  /**
   * Lets the user edit cells and move images (a read-only sheet only
   * selects). A dropped Sheet is editable.
   *
   * @wren-design
   * @wren-default true
   */
  editable(editable: boolean): this {
    if (this.#editable === editable) return this;
    this.#editable = editable;
    if (!editable && this.#editing) this.#cancelEdit(false);
    this.#renderSelection();
    this.#renderImageSelection();
    return this;
  }

  /** Whether the user can edit the sheet. */
  isEditable(): boolean {
    return this.#editable;
  }

  /** Whether the user is typing in a cell: what is typed is not in the document
   *  yet (`commitEdit`). */
  isEditing(): boolean {
    return this.#editing !== null;
  }

  /** Ends an open cell edit and keeps what was typed (`onCellCommit`), as Enter does without moving.
   *
   *  A command from outside the grid (a toolbar button, which leaves the
   *  focus in the cell editor) calls it first, so it acts on the cell's new
   *  value instead of discarding the edit. Nothing happens when no cell is
   *  being edited. */
  commitEdit(): this {
    if (this.#editing) this.#commitEdit(0, 0, false);
    return this;
  }

  /** Puts the keyboard focus in the grid. */
  override focus(): this {
    super.focus(true);
    return this;
  }

  /** The active cell or the selection moved (the sheet keeps it already). */
  onSelectionChange(handler: (change: SheetSelectionChange) => void): this {
    this.#selectionHandlers.add(handler);
    return this;
  }

  /**
   * A cell was edited: its position and the text typed. Parse it, compute
   * what depends on it, and show the new document.
   *
   * @wren-design
   */
  onCellCommit(handler: (commit: SheetCellCommit) => void): this {
    this.#commitHandlers.add(handler);
    return this;
  }

  /** A column or row was dragged to a new size. */
  onCellResize(handler: (resize: SheetResize) => void): this {
    this.#resizeHandlers.add(handler);
    return this;
  }

  /** An image was selected, moved, resized, deleted, or double-clicked to edit. */
  onImageAction(handler: (action: SheetImageAction) => void): this {
    this.#imageHandlers.add(handler);
    return this;
  }

  /** The selected cells were cleared (Delete). */
  onClear(handler: (clear: SheetClear) => void): this {
    this.#clearHandlers.add(handler);
    return this;
  }

  /** The fill handle was dragged across cells. */
  onFill(handler: (fill: SheetFill) => void): this {
    this.#fillHandlers.add(handler);
    return this;
  }

  /**
   * Undo or redo was pressed in the grid (a cell being edited keeps its own
   * undo); `preventDefault()` when the program did it.
   */
  onHistory(handler: (request: SheetHistoryRequest) => void): this {
    this.#historyHandlers.add(handler);
    return this;
  }

  // ── events out ──────────────────────────────────────────────────────────

  #emitSelection(): void {
    const change: SheetSelectionChange = {
      active: copyPosition(this.#active),
      selection: copySelection(this.#selection),
    };
    for (const handler of this.#selectionHandlers.values()) handler(change);
  }

  #emitImage(action: SheetImageAction): void {
    if (action.type === "select") {
      this.#selectedImageId = action.imageId;
      this.#renderImageSelection();
    }
    for (const handler of this.#imageHandlers.values()) handler(action);
  }

  #select(active: SheetPosition, selection: SheetSelection | null, reveal = true): void {
    const changed =
      active.col !== this.#active.col ||
      active.row !== this.#active.row ||
      JSON.stringify(selection) !== JSON.stringify(this.#selection);
    this.#active = active;
    this.#selection = selection;
    this.#renderSelection();
    if (reveal) this.#reveal(selection?.end ?? active);
    if (changed) this.#emitSelection();
  }

  #deselectImage(): void {
    if (this.#selectedImageId !== null) this.#emitImage({ type: "select", imageId: null });
  }

  // ── keyboard ────────────────────────────────────────────────────────────

  #key(event: {
    readonly kind: "down" | "up";
    readonly key: string;
    readonly composing: boolean;
    readonly modifiers: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean };
  }): WidgetEventResponse | undefined {
    if (event.kind !== "down" || event.composing) return;
    const key: GridKey = { key: event.key, ...event.modifiers };
    if (this.#editing) {
      const intent = gridEditKeyIntent(key);
      if (!intent) return;
      if (intent.type === "cancel") this.#cancelEdit(true);
      else this.#commitEdit(intent.dCol, intent.dRow, true);
      return { type: "consume" };
    }
    const intent = gridKeyIntent({ active: this.#active, selection: this.#selection }, key, {
      size: { cols: this.#axes.cols.count, rows: this.#axes.rows.count },
      pageRows: Math.max(1, Math.floor(this.#viewport.height / SHEET_GRID.rowHeight) - 1),
      editable: this.#editable,
      imageSelected: this.#selectedImageId !== null,
    });
    if (!intent) return;
    switch (intent.type) {
      case "history": {
        let prevented = false;
        const wasPrevented = () => prevented;
        const request: SheetHistoryRequest = {
          action: intent.action,
          preventDefault: () => {
            prevented = true;
          },
        };
        for (const handler of this.#historyHandlers.values()) handler(request);
        return wasPrevented() ? { type: "consume" } : undefined;
      }
      case "select":
        this.#select(intent.state.active, intent.state.selection);
        return { type: "consume" };
      case "edit":
        this.#beginEdit(this.#active, intent.initial);
        return { type: "consume" };
      case "clear": {
        const clear: SheetClear = {
          selection: requiredValue(
            copySelection(intent.selection),
            "sheet.ts: expected copySelection(intent.selection)",
          ),
        };
        for (const handler of this.#clearHandlers.values()) handler(clear);
        return { type: "consume" };
      }
      case "delete-image":
        if (this.#selectedImageId)
          this.#emitImage({ type: "delete", imageId: this.#selectedImageId });
        return { type: "consume" };
    }
  }

  // ── editing ─────────────────────────────────────────────────────────────

  #beginEdit(point: SheetPosition, initial: string | null): void {
    if (!this.#editable) return;
    if (this.#editing) this.#commitEdit(0, 0, false);
    this.#deselectImage();
    if (point.col !== this.#active.col || point.row !== this.#active.row || this.#selection)
      this.#select({ col: point.col, row: point.row }, null);
    else this.#reveal(point);
    this.#editing = { col: point.col, row: point.row };
    this.#textBefore = this.#editTextAt(point);
    const text = initial ?? this.#textBefore;
    this.#placeEditor(point);
    this.#editor.value(text).hidden(false);
    if (this.lifecycle === "mounted") {
      this.#editor.focus(true);
      this.#editor.setSelectionRange(text.length, text.length);
    }
    this.#renderSelection();
  }

  #editTextAt({ col, row }: SheetPosition): string {
    return editText(propertyAt(this.#document.cells, columnLetter(col) + String(row)));
  }

  #placeEditor(point: SheetPosition): void {
    const rect = cellRect(this.#axes, point);
    this.#editor
      .move(rect.left, rect.top, Math.max(rect.width, 60), rect.height)
      // The line fills the box inside the 2px border, so the text sits in the
      // middle on a renderer that does not centre a field's line itself.
      .lineHeight(`${String(Math.max(0, rect.height - 4))}px`);
  }

  #stopEdit(): SheetPosition | null {
    const editing = this.#editing;
    if (!editing) return null;
    this.#editing = null;
    this.#editor.hidden(true);
    this.#renderSelection();
    return editing;
  }

  #commitEdit(dCol: number, dRow: number, refocus: boolean): void {
    const text = this.#editor.getValue();
    const position = this.#stopEdit();
    if (!position) return;
    const commit: SheetCellCommit = { position: copyPosition(position), text };
    // Nothing was typed, and the cell has changed since: what it has now stays.
    const isStale = text === this.#textBefore && text !== this.#editTextAt(position);
    if (!isStale) for (const handler of this.#commitHandlers.values()) handler(commit);
    if (dCol || dRow)
      this.#select(
        {
          col: Math.max(1, Math.min(this.#axes.cols.count, position.col + dCol)),
          row: Math.max(1, Math.min(this.#axes.rows.count, position.row + dRow)),
        },
        null,
      );
    if (refocus) this.focus();
  }

  #cancelEdit(refocus: boolean): void {
    if (!this.#stopEdit()) return;
    if (refocus) this.focus();
  }

  // ── pointer ─────────────────────────────────────────────────────────────

  /** A pointer sample's place in the grid body (the content box is the target). */
  #bodyPoint(event: PointerSample): { x: number; y: number } {
    return { x: event.clientX - event.bounds.left, y: event.clientY - event.bounds.top };
  }

  #cellPointer(event: PointerSample): WidgetEventResponse | undefined {
    const gesture = this.#gesture;
    if (event.phase === "down") {
      if (event.id !== this.#content.id) return;
      const { x, y } = this.#bodyPoint(event);
      const point = cellAt(this.#axes, x, y);
      if (this.#editing) this.#commitEdit(0, 0, false);
      this.#deselectImage();
      this.focus();
      if (event.button === 2) {
        const state = secondaryPressCell(
          { active: this.#active, selection: this.#selection },
          point,
        );
        this.#select(state.active, state.selection, false);
        return;
      }
      if (event.button !== 0) return;
      const state = pressCell(
        { active: this.#active, selection: this.#selection },
        point,
        event.modifiers.shift,
      );
      this.#select(state.active, state.selection, false);
      if (!event.modifiers.shift) {
        this.#gesture = { type: "range", pointerId: event.pointerId, anchor: point };
        this.#content.capturePointer(event.pointerId);
      }
      return { type: "prevent-default" };
    }
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (gesture.type === "range" || gesture.type === "fill") {
      const { x, y } = this.#bodyPoint(event);
      const point = cellAt(this.#axes, x, y);
      if (event.phase === "move") {
        if (gesture.type === "range")
          this.#select(gesture.anchor, dragRange(gesture.anchor, point), false);
        else this.#select(gesture.origin, fillRange(gesture.origin, point), false);
      } else if (event.phase === "up" || event.phase === "cancel") {
        this.#gesture = null;
        this.#content.releasePointer(event.pointerId);
        if (gesture.type === "fill" && event.phase === "up" && this.#selection) {
          const fill: SheetFill = {
            origin: copyPosition(gesture.origin),
            selection: requiredValue(
              copySelection(this.#selection),
              "sheet.ts: expected copySelection(this.#selection)",
            ),
          };
          for (const handler of this.#fillHandlers.values()) handler(fill);
        }
      }
      return { type: "consume" };
    }
    return;
  }

  #fillPointer(event: PointerSample): WidgetEventResponse | undefined {
    if (event.phase !== "down") return;
    if (!this.#editable || event.button !== 0) return { type: "consume" };
    if (this.#editing) this.#commitEdit(0, 0, false);
    this.focus();
    this.#gesture = {
      type: "fill",
      pointerId: event.pointerId,
      origin: copyPosition(this.#active),
    };
    // The content box follows the drag: its pointer handler reads the cell
    // under the pointer from the content's own bounds.
    this.#content.capturePointer(event.pointerId);
    return { type: "consume" };
  }

  #resizePointer(
    event: PointerSample,
    axis: "column" | "row",
    view: HeaderView,
  ): WidgetEventResponse | undefined {
    const at = axis === "column" ? event.clientX : event.clientY;
    if (event.phase === "down") {
      if (!this.#editable || event.button !== 0) return { type: "consume" };
      if (this.#editing) this.#commitEdit(0, 0, false);
      this.#deselectImage();
      const start =
        axis === "column" ? this.#axes.cols.size(view.index) : this.#axes.rows.size(view.index);
      this.#gesture = {
        type: "resize",
        pointerId: event.pointerId,
        axis,
        index: view.index,
        start,
        from: at,
        size: start,
      };
      view.grip.capturePointer(event.pointerId);
      return { type: "consume" };
    }
    const gesture = this.#gesture;
    if (gesture?.type !== "resize" || gesture.pointerId !== event.pointerId) return;
    if (event.phase === "move") {
      gesture.size = resizedSize(axis, gesture.start, at - gesture.from);
      this.#previewSize(axis, gesture.index, gesture.size);
    } else if (event.phase === "up" || event.phase === "cancel") {
      this.#gesture = null;
      view.grip.releasePointer(event.pointerId);
      const size =
        event.phase === "up" ? resizedSize(axis, gesture.start, at - gesture.from) : gesture.start;
      // Put the document's sizes back; the program's answer (if any) redraws.
      this.#measureGrid();
      this.#render();
      if (event.phase === "up" && size !== gesture.start) {
        const resize: SheetResize = { axis, index: gesture.index, size };
        for (const handler of this.#resizeHandlers.values()) handler(resize);
      }
    }
    return { type: "consume" };
  }

  #previewSize(axis: "column" | "row", index: number, size: number): void {
    const cols = { ...this.#document.cols },
      rows = { ...this.#document.rows };
    if (axis === "column") cols[columnLetter(index)] = size;
    else rows[String(index)] = size;
    this.#measureGrid(cols, rows);
    this.#render();
  }

  #imagePointer(
    event: PointerSample,
    id: string | null,
    corner: ImageCorner | null,
  ): WidgetEventResponse | undefined {
    if (event.phase === "down") {
      if (!id || event.button !== 0) return { type: "consume" };
      const view = this.#images.get(id);
      if (!view) return { type: "consume" };
      if (this.#editing) this.#commitEdit(0, 0, false);
      if (this.#selectedImageId !== id) this.#emitImage({ type: "select", imageId: id });
      this.focus();
      if (!this.#editable) return { type: "consume" };
      const start = this.#imageRect(view.record);
      this.#gesture = {
        type: "image",
        pointerId: event.pointerId,
        id,
        corner,
        start,
        x: event.clientX,
        y: event.clientY,
        rect: start,
      };
      const handle = corner ? this.#imageHandles[CORNERS.indexOf(corner)] : view.picture;
      if (!handle) throw new Error("Spreadsheet image resize handle is missing");
      handle.capturePointer(event.pointerId);
      return { type: "consume" };
    }
    const gesture = this.#gesture;
    if (gesture?.type !== "image" || gesture.pointerId !== event.pointerId) return;
    const dx = event.clientX - gesture.x,
      dy = event.clientY - gesture.y;
    if (event.phase === "move") {
      gesture.rect = gesture.corner
        ? resizedImageRect(gesture.start, gesture.corner, dx, dy, event.modifiers.shift)
        : { ...gesture.start, left: gesture.start.left + dx, top: gesture.start.top + dy };
      this.#placeImage(gesture.id, gesture.rect);
      return { type: "consume" };
    }
    if (event.phase !== "up" && event.phase !== "cancel") return;
    this.#gesture = null;
    (gesture.corner
      ? this.#imageHandles[CORNERS.indexOf(gesture.corner)]
      : this.#images.get(gesture.id)?.picture
    )?.releasePointer(event.pointerId);
    const rect = gesture.rect;
    const moved =
      event.phase === "up" &&
      (gesture.corner
        ? !sameRect(gesture.start, rect)
        : Math.abs(rect.left - gesture.start.left) + Math.abs(rect.top - gesture.start.top) > 2);
    // Back where the document has it; the program's answer moves it.
    this.#placeImage(gesture.id, gesture.start);
    if (!moved) return { type: "consume" };
    const anchor = pointAnchor(this.#axes, rect.left, rect.top);
    this.#emitImage(
      gesture.corner
        ? {
            type: "resize",
            imageId: gesture.id,
            anchor,
            w: Math.round(rect.width),
            h: Math.round(rect.height),
          }
        : { type: "move", imageId: gesture.id, anchor },
    );
    return { type: "consume" };
  }

  // ── rendering ───────────────────────────────────────────────────────────

  #measureGrid(cols = this.#document.cols, rows = this.#document.rows): void {
    this.#axes = gridAxes(cols, rows, gridSize(this.#document, this.#active));
  }

  #render(): void {
    const { cols, rows } = this.#axes;
    this.#content.w(cols.total).h(rows.total);
    this.#columnHeaders.w(cols.total);
    this.#rowHeaders.h(rows.total);
    for (const view of this.#cells) view.look = "";
    this.#renderWindow();
    this.#renderSelection();
    this.#renderImages();
  }

  /** Brings the visible cells and headers up to date with the scroll and viewport. */
  #renderWindow(): void {
    const { cols, rows } = this.#axes;
    const { left, top } = this.#scroll;
    this.#columnHeaders.left(-left);
    this.#rowHeaders.top(-top);
    const c = cols.range(left, this.#viewport.width, OVERSCAN);
    const r = rows.range(top, this.#viewport.height, OVERSCAN);
    this.#renderCells(c.first, c.last, r.first, r.last);
    this.#renderHeaders(this.#columns, this.#columnHeaders, "column", c.first, c.last);
    this.#renderHeaders(this.#rows, this.#rowHeaders, "row", r.first, r.last);
  }

  #renderCells(c0: number, c1: number, r0: number, r1: number): void {
    const wanted = new Map<string, { col: number; row: number }>();
    for (let row = r0; row <= r1; row++)
      for (let col = c0; col <= c1; col++)
        wanted.set(`${String(col)},${String(row)}`, { col, row });
    const free: CellView[] = [];
    for (const view of this.#cells) {
      if (wanted.has(view.key)) {
        const point = requiredValue(
          wanted.get(view.key),
          "sheet.ts: expected wanted.get(view.key)",
        );
        wanted.delete(view.key);
        this.#paintCell(view, point.col, point.row);
      } else free.push(view);
    }
    for (const [key, point] of wanted) {
      let view = free.pop();
      if (!view) {
        const text = new Text("")
          .absolute()
          .noPointer()
          .noSelect()
          .padX(6)
          .lineHeight("21px")
          .verticalAlignment("middle")
          .nowrap()
          .ellipsis()
          .borderRight(GRID_LINE, 1)
          .borderBottom(GRID_LINE, 1);
        view = { text, key: "", shown: "", look: "", rect: null };
        this.#cells.push(view);
        this.#cellLayer.child(text);
      }
      view.key = key;
      view.text.hidden(false);
      this.#paintCell(view, point.col, point.row);
    }
    // Cells left over (the viewport shrank) go: a hidden widget still costs
    // every layout pass. A steady scroll reuses what leaves before this.
    for (const view of free) {
      this.#cells.splice(this.#cells.indexOf(view), 1);
      this.#cellLayer.remove(view.text);
      view.text.dispose();
    }
  }

  #paintCell(view: CellView, col: number, row: number): void {
    const rect = cellRect(this.#axes, { col, row });
    if (!sameRect(view.rect, rect)) {
      view.text.move(rect.left, rect.top, rect.width, rect.height);
      view.rect = rect;
    }
    const cell = propertyAt(this.#document.cells, columnLetter(col) + String(row));
    const shown = displayText(cell);
    if (shown !== view.shown) {
      view.text.text(shown);
      view.shown = shown;
    }
    const error = typeof cell?.v === "string" && cell.v.startsWith("#");
    const look = `${cell?.bold ? "b" : ""}${cell?.italic ? "i" : ""}${cell?.align ?? "left"}${error ? "!" : ""}`;
    if (look === view.look) return;
    view.look = look;
    view.text
      .weight(cell?.bold ? "bold" : "normal")
      .italic(!!cell?.italic)
      .textAlign(cell?.align ?? "left")
      .foreground(error ? Color.danger : null);
  }

  #renderHeaders(
    pool: HeaderView[],
    host: Box,
    axis: "column" | "row",
    first: number,
    last: number,
  ): void {
    const along = axis === "column" ? this.#axes.cols : this.#axes.rows;
    const wanted = new Set<number>();
    for (let index = first; index <= last; index++) wanted.add(index);
    const free: HeaderView[] = [];
    for (const view of pool) {
      if (wanted.has(view.index)) wanted.delete(view.index);
      else free.push(view);
    }
    for (const index of wanted) {
      let view = free.pop();
      if (!view) {
        const label = new Text("")
          .absolute()
          .noPointer()
          .noSelect()
          .size(14)
          .weight(600)
          .textAlign("center")
          .verticalAlignment("middle")
          .lineHeight(1)
          .background(HEADER_FILL)
          .borderRight(HEADER_LINE, 1)
          .borderBottom(HEADER_LINE, 1);
        const grip = new Box()
          .absolute()
          .cursor(axis === "column" ? "col-resize" : "row-resize")
          .ownsTouch();
        const created: HeaderView = { label, grip, index: 0, rect: null };
        grip.onPointer((event) => this.#resizePointer(event, axis, created));
        view = created;
        pool.push(view);
        host.child(label).child(grip);
      }
      view.index = index;
      view.rect = null;
      view.label.text(axis === "column" ? columnLetter(index) : String(index)).hidden(false);
      view.grip.hidden(false);
    }
    for (const view of free) {
      pool.splice(pool.indexOf(view), 1);
      host.remove(view.label);
      host.remove(view.grip);
      view.label.dispose();
      view.grip.dispose();
    }
    for (const view of pool) {
      if (!view.index) continue;
      const start = along.start(view.index),
        size = along.size(view.index);
      const rect =
        axis === "column"
          ? { left: start, top: 0, width: size, height: SHEET_GRID.headerHeight }
          : { left: 0, top: start, width: SHEET_GRID.headerWidth, height: size };
      if (sameRect(view.rect, rect)) continue;
      view.rect = rect;
      view.label.move(rect.left, rect.top, rect.width, rect.height);
      if (axis === "column") view.grip.move(start + size - 4, 0, 4, rect.height);
      else view.grip.move(0, start + size - 4, rect.width, 4);
    }
  }

  #renderSelection(): void {
    const active = cellRect(this.#axes, this.#active);
    const selection = this.#selection;
    if (selection) {
      const range = rangeRect(this.#axes, selection);
      this.#rangeFill.move(range.left, range.top, range.width, range.height).hidden(false);
      this.#activeFill.move(active.left, active.top, active.width, active.height).hidden(false);
    } else {
      this.#rangeFill.hidden(true);
      this.#activeFill.hidden(true);
    }
    this.#activeOutline
      .move(active.left, active.top, active.width, active.height)
      .hidden(this.#editing !== null);
    this.#fillHandle
      .move(active.left + active.width - 4, active.top + active.height - 4)
      .hidden(!this.#editable || this.#editing !== null);
  }

  #imageRect(image: SheetImage): GridRect {
    const at = anchorPoint(this.#axes, image.anchor);
    return { left: at.x, top: at.y, width: image.w, height: image.h };
  }

  #renderImages(): void {
    const records = new Map(this.#document.images.map((image) => [image.id, image]));
    for (const [id, view] of this.#images)
      if (!records.has(id)) {
        this.#imageLayer.remove(view.picture);
        view.picture.dispose();
        this.#images.delete(id);
      }
    for (const record of this.#document.images) {
      let view = this.#images.get(record.id);
      const source = imageSource(record);
      if (!view) {
        const picture = new Image(source, record.kind === "image" ? record.alt : "")
          .absolute()
          .fit("fill")
          .cursor("grab")
          .ownsTouch();
        const id = record.id;
        picture
          .onPointer((event) => this.#imagePointer(event, id, null))
          .onDoubleClick((sample) => {
            sample.consume();
            if (this.#editable) this.#emitImage({ type: "edit-request", imageId: id });
          });
        view = { picture, record, source, alt: record.kind === "image" ? record.alt : "" };
        this.#images.set(record.id, view);
        this.#imageLayer.child(picture);
      } else {
        if (view.source !== source) {
          view.picture.source(source);
          view.source = source;
        }
        // A retained picture keeps describing its current record.
        const alt = record.kind === "image" ? record.alt : "";
        if (view.alt !== alt) {
          view.picture.alt(alt);
          view.alt = alt;
        }
      }
      view.record = record;
      this.#placeImage(record.id, this.#imageRect(record));
    }
    if (this.#selectedImageId && !records.has(this.#selectedImageId))
      this.#emitImage({ type: "select", imageId: null });
    else this.#renderImageSelection();
  }

  #placeImage(id: string, rect: GridRect): void {
    this.#images.get(id)?.picture.move(rect.left, rect.top, rect.width, rect.height);
    if (id === this.#selectedImageId) this.#placeImageChrome(rect);
  }

  #renderImageSelection(): void {
    const view = this.#selectedImageId ? this.#images.get(this.#selectedImageId) : undefined;
    this.#imageFrame.hidden(!view);
    const handles = !!view && this.#editable;
    for (const handle of this.#imageHandles) handle.hidden(!handles);
    this.#imageTools.hidden(!handles);
    if (!view) return;
    this.#imageEdit.hidden(view.record.kind === "image");
    this.#placeImageChrome(this.#imageRect(view.record));
  }

  #placeImageChrome(rect: GridRect): void {
    this.#imageFrame.move(rect.left, rect.top, rect.width, rect.height);
    CORNERS.forEach((corner, index) => {
      const handle = this.#imageHandles[index];
      if (!handle) throw new Error("Spreadsheet image resize handle is missing");
      handle.move(
        corner.includes("w") ? rect.left - 5 : rect.left + rect.width - 3,
        corner.includes("n") ? rect.top - 5 : rect.top + rect.height - 3,
      );
    });
    // The Edit/Delete tools sit above the image, or below it at the top edge.
    const tools = { width: this.#imageEdit.isHidden() ? 32 : 60, height: 28 };
    const above = rect.top - tools.height - 4;
    this.#imageTools.move(
      Math.max(0, rect.left + rect.width / 2 - tools.width / 2),
      above < 0 ? rect.top + rect.height + 4 : above,
    );
  }

  /** Scrolls the least distance that shows a cell. */
  #reveal(point: SheetPosition): void {
    const rect = cellRect(this.#axes, point);
    const { width, height } = this.#viewport;
    let { left, top } = this.#scroll;
    if (rect.left < left) left = rect.left;
    else if (rect.left + rect.width > left + width) left = rect.left + rect.width - width;
    if (rect.top < top) top = rect.top;
    else if (rect.top + rect.height > top + height) top = rect.top + rect.height - height;
    if (left === this.#scroll.left && top === this.#scroll.top) return;
    if (this.lifecycle === "mounted") this.#scroller.scrollTo(Math.max(0, left), Math.max(0, top));
  }
}
