// Renderer-neutral contract for the spreadsheet capability.
//
// A sheet renderer owns the grid, editors, image overlays, and native event
// plumbing. Only document-shaped values and semantic actions/events cross this
// boundary. Images are already render-ready here: application formats (such
// as clipart or FancyText records) must be mapped before reaching the renderer.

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

/** A closed, renderer-ready image description. */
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

export interface SheetState {
  readonly document: SheetDocument;
  readonly active: SheetPosition;
  readonly selection: SheetSelection | null;
  readonly selectedImageId: string | null;
  readonly editable: boolean;
}

export type SheetAction = { readonly type: "focus" };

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
