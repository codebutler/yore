// Renderer-neutral contract for the spreadsheet capability.
//
// A sheet renderer owns the grid, editors, image overlays, and native event
// plumbing. Only document-shaped values and semantic actions/events cross this
// boundary. Images are already render-ready here: application formats (such
// as clipart or FancyText records) must be mapped before reaching the renderer.

export type SheetCellValue = string | number | boolean | null;

export interface SheetCell {
  readonly f?: string;
  readonly v?: SheetCellValue;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly align?: "left" | "center" | "right";
  readonly fmt?: "number" | "currency" | "percent";
}

/** A cell coordinate, optionally with a pixel offset for an anchored image. */
export interface SheetPosition {
  readonly col: number;
  readonly row: number;
  readonly dx?: number;
  readonly dy?: number;
}

export interface SheetSelection {
  readonly start: SheetPosition;
  readonly end: SheetPosition;
}

/** A closed, renderer-ready image description. */
export type SheetImage =
  | {
      readonly id: string;
      readonly kind: "image";
      readonly anchor: SheetPosition;
      readonly w: number;
      readonly h: number;
      readonly src: string;
      readonly alt: string;
    }
  | {
      readonly id: string;
      readonly kind: "markup";
      readonly anchor: SheetPosition;
      readonly w: number;
      readonly h: number;
      readonly markup: string;
    };

export interface SheetDocument {
  readonly version: number;
  readonly cells: Readonly<Record<string, SheetCell>>;
  readonly cols: Readonly<Record<string, number>>;
  readonly rows: Readonly<Record<string, number>>;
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

export type SheetHistoryAction = { readonly type: "undo" } | { readonly type: "redo" };

export interface SheetSelectionChange {
  readonly active: SheetPosition;
  readonly selection: SheetSelection | null;
}

export interface SheetCellCommit {
  readonly position: SheetPosition;
  /** Raw editor text; formula parsing and value coercion belong to the app. */
  readonly text: string;
}

export interface SheetResize {
  readonly axis: "column" | "row";
  readonly index: number;
  readonly size: number;
}

export interface SheetClear {
  readonly selection: SheetSelection;
}

export interface SheetFill {
  readonly source: SheetPosition;
  readonly selection: SheetSelection;
}

export type SheetImageAction =
  | { readonly type: "select"; readonly imageId: string | null }
  | { readonly type: "move"; readonly imageId: string; readonly anchor: SheetPosition }
  | {
      readonly type: "resize";
      readonly imageId: string;
      readonly anchor: SheetPosition;
      readonly w: number;
      readonly h: number;
    }
  | { readonly type: "delete"; readonly imageId: string }
  | { readonly type: "edit-request"; readonly imageId: string };
