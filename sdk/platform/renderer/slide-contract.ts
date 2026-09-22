// Renderer-neutral contract for the Slide card editor.
//
// The renderer owns card realization, pointer tracking, text editing, paint
// canvases, and presentation mechanics. The application supplies a closed
// value document and receives semantic edits; no native nodes or selectors
// cross this boundary.

export type SlideMode = "author" | "present";
export type SlideLayer = "card" | "background";
export type SlideTool = "pointer" | "text" | "button" | "image" | "shape" | "paint";
export type SlidePaintTool = "pencil" | "brush" | "eraser" | "line" | "rect" | "ellipse" | "fill";

export interface SlideTextRun {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
}

interface SlideObjectBase {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type SlideObject =
  | (SlideObjectBase & {
      readonly kind: "text";
      readonly text: string;
      readonly runs?: readonly SlideTextRun[];
    })
  | (SlideObjectBase & { readonly kind: "button"; readonly label: string })
  | (SlideObjectBase & { readonly kind: "image"; readonly src: string; readonly alt: string })
  | (SlideObjectBase & {
      readonly kind: "shape";
      readonly shape: "rect" | "ellipse" | "line";
      readonly stroke: string;
      readonly strokeWidth: number;
      readonly fill: string;
    });

export interface SlideBackground {
  readonly id: string;
  readonly paint?: string;
  readonly objects: readonly SlideObject[];
}

export interface SlideCard {
  readonly id: string;
  readonly backgroundId: string;
  readonly paint?: string;
  readonly transition: string;
  readonly objects: readonly SlideObject[];
}

export interface SlideDocument {
  readonly version: number;
  readonly width: number;
  readonly height: number;
  readonly backgrounds: readonly SlideBackground[];
  readonly cards: readonly SlideCard[];
}

export interface SlideState {
  readonly document: SlideDocument;
  readonly card: number;
  readonly layer: SlideLayer;
  readonly mode: SlideMode;
  readonly tool: SlideTool;
  readonly paintTool: SlidePaintTool;
  readonly paintColor: string;
  readonly paintSize: number;
  readonly selectedId: string | null;
  readonly editable: boolean;
}

export type SlideAction =
  | { readonly type: "focus" }
  | {
      readonly type: "start-presentation";
      readonly document: SlideDocument;
      readonly card: number;
    }
  | { readonly type: "navigate-presentation"; readonly card: number }
  | { readonly type: "stop-presentation" }
  | { readonly type: "export-pdf"; readonly document: SlideDocument };

export type SlideResult =
  | { readonly type: "none" }
  | { readonly type: "bytes-task"; readonly value: Promise<Uint8Array> };

export type SlideObjectChange =
  | {
      readonly type: "create";
      readonly layer: SlideLayer;
      readonly object: SlideObject;
    }
  | {
      readonly type: "move";
      readonly layer: SlideLayer;
      readonly id: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "resize";
      readonly layer: SlideLayer;
      readonly id: string;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | { readonly type: "delete"; readonly layer: SlideLayer; readonly id: string };

export interface SlideSelectionChange {
  readonly id: string | null;
  readonly layer: SlideLayer;
}

export interface SlideTextEdit {
  readonly layer: SlideLayer;
  readonly id: string;
  readonly text: string;
  readonly runs: readonly SlideTextRun[];
}

export interface SlideImageRequest {
  readonly layer: SlideLayer;
  readonly x: number;
  readonly y: number;
}

export interface SlideObjectEditRequest {
  readonly layer: SlideLayer;
  readonly id: string;
  readonly kind: "button" | "shape";
}

export interface SlidePaintChange {
  readonly layer: SlideLayer;
  readonly paint: string;
}

export interface SlidePlayLink {
  readonly id: string;
  readonly layer: SlideLayer;
}

export interface SlidePlayNavigation {
  readonly card: number;
}

export type SlidePlayStop = Record<string, never>;

export type SlideHistoryAction = { readonly type: "undo" } | { readonly type: "redo" };

/** Standalone retained object content; geometry is supplied by its parent. */
export interface SlideObjectViewState {
  readonly object: SlideObject;
  readonly mode: SlideMode;
  /** Text objects only: in-place editing is active. Leaving it commits. */
  readonly editing?: boolean;
}

/** One canvas, with no knowledge of the document's layers or selection. */
export interface SlidePaintLayerState {
  readonly paint?: string;
  readonly width: number;
  readonly height: number;
  readonly active: boolean;
  readonly tool: SlidePaintTool;
  readonly color: string;
  readonly size: number;
}
export type SlidePaintLayerChange = Omit<SlidePaintChange, "layer">;
