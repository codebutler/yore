// Spreadsheet capability widget (#950).
//
// The renderer owns the grid, cell editor, image realization, and native event
// handling. Formula policy remains application-owned; this widget retains only
// value-shaped document/view state and routes semantic sheet events.

import type {
  RenderResult,
  SheetAction,
  SheetCellCommit,
  SheetClear,
  SheetDocument,
  SheetFill,
  SheetImageAction,
  SheetHistoryAction,
  SheetPosition,
  SheetResize,
  SheetSelection,
  SheetSelectionChange,
  SheetState,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type {
  SheetAction,
  SheetCell,
  SheetCellCommit,
  SheetCellValue,
  SheetClear,
  SheetDocument,
  SheetFill,
  SheetImage,
  SheetImageAction,
  SheetHistoryAction,
  SheetPosition,
  SheetResize,
  SheetSelection,
  SheetSelectionChange,
} from "../../../platform/renderer/types.ts";

/** Undo or redo was asked for with its key in the sheet. */
export interface SheetHistoryRequest {
  /** "undo" or "redo". */
  readonly action: SheetHistoryAction;
  /**
   * The program did it: the cell editor's own undo does not run.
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
  #state: SheetState;

  /** A sheet showing a document (an empty one if none is given). */
  constructor(document: SheetDocument = EMPTY_DOCUMENT) {
    super("sheet");
    this.#state = {
      document: copyDocument(document),
      active: { col: 1, row: 1 },
      selection: null,
      selectedImageId: null,
      editable: false,
    };
    this.content({ sheet: this.#state });
    this.grow().flexCol().minW(0).minH(0);
    this.onSheetSelectionChangeEvent((event) => {
      this.#state = {
        ...this.#state,
        active: copyPosition(event.change.active),
        selection: copySelection(event.change.selection),
      };
      this.content({ sheet: this.#state });
    });
    this.onSheetImageActionEvent((event) => {
      if (event.action.type !== "select") return;
      this.#state = { ...this.#state, selectedImageId: event.action.imageId };
      this.content({ sheet: this.#state });
    });
  }

  #setState(changes: Partial<SheetState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ sheet: this.#state });
  }

  #command(action: SheetAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "sheet", id: this.id, action });
  }

  /** Shows a document: its cells, column widths, row heights and images. */
  document(document: SheetDocument): this {
    return this.#setState({ document: copyDocument(document) });
  }

  /** The document showing. */
  getDocument(): SheetDocument {
    return this.#state.document;
  }

  /** Moves the active cell. */
  activeCell(position: SheetPosition): this {
    return this.#setState({ active: copyPosition(position) });
  }

  /** The active cell. */
  getActiveCell(): SheetPosition {
    return this.#state.active;
  }

  /** Selects a block of cells (null: just the active cell). */
  selection(selection: SheetSelection | null): this {
    return this.#setState({ selection: copySelection(selection) });
  }

  /** The selected block, or null. */
  getSelection(): SheetSelection | null {
    return this.#state.selection;
  }

  /** Selects an image by id (null: none). */
  selectedImage(imageId: string | null): this {
    return this.#setState({ selectedImageId: imageId });
  }

  /** The selected image's id, or null. */
  getSelectedImage(): string | null {
    return this.#state.selectedImageId;
  }

  /**
   * Lets the user edit cells and move images (a read-only sheet only
   * selects). A dropped Sheet is editable.
   *
   * @wren-design
   * @wren-default true
   */
  editable(editable: boolean): this {
    return this.#setState({ editable });
  }

  /** Whether the user can edit the sheet. */
  isEditable(): boolean {
    return this.#state.editable;
  }

  /** Puts the keyboard focus in the grid. */
  override focus(): this {
    this.#command({ type: "focus" });
    return this;
  }

  /** The active cell or the selection moved (the sheet keeps it already). */
  onSelectionChange(handler: (change: SheetSelectionChange) => void): this {
    return this.onSheetSelectionChangeEvent((event) => handler(event.change));
  }

  /**
   * A cell was edited: its position and the text typed. Parse it, compute
   * what depends on it, and show the new document.
   *
   * @wren-design
   */
  onCellCommit(handler: (commit: SheetCellCommit) => void): this {
    return this.onSheetCellCommitEvent((event) => handler(event.commit));
  }

  /** A column or row was dragged to a new size. */
  onCellResize(handler: (resize: SheetResize) => void): this {
    return this.onSheetResizeEvent((event) => handler(event.resize));
  }

  /** An image was selected, moved, resized, deleted, or double-clicked to edit. */
  onImageAction(handler: (action: SheetImageAction) => void): this {
    return this.onSheetImageActionEvent((event) => handler(event.action));
  }

  /** The selected cells were cleared (Delete). */
  onClear(handler: (clear: SheetClear) => void): this {
    return this.onSheetClearEvent((event) => handler(event.clear));
  }

  /** The fill handle was dragged across cells. */
  onFill(handler: (fill: SheetFill) => void): this {
    return this.onSheetFillEvent((event) => handler(event.fill));
  }

  /** Undo or redo was pressed in the sheet; `preventDefault()` when the program did it. */
  onHistory(handler: (request: SheetHistoryRequest) => void): this {
    return this.onSheetHistoryEvent((event) => {
      let prevented = false;
      handler({
        action: event.action,
        preventDefault: () => {
          prevented = true;
        },
      });
      return prevented ? { type: "prevent-default" } : undefined;
    });
  }
}
