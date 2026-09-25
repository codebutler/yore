// Renderer-neutral contract for Slide content.
//
// `Slide` is the player (in-window Play, Present, PDF); authoring is the
// DesignSurface composition over `SlideObjectView` + `SlidePaintLayer`. The
// application supplies closed value documents and receives semantic edits;
// no native nodes or selectors cross this boundary.

import type { ThemeColor } from "./types.ts";

export type SlideMode = "author" | "present";
export type SlideLayer = "card" | "background";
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
      /** `Color` text (`accent`, `#336699`, `#336699/#88aadd`); a theme
       *  colour or a pair stays live, following the accent and mode. */
      readonly stroke: string;
      readonly strokeWidth: number;
      /** `Color` text, or `none`. */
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

/** What the player shows: the document, the card, and whether Play is on. */
export interface SlideState {
  readonly document: SlideDocument;
  readonly card: number;
  readonly mode: SlideMode;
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

export interface SlideTextEdit {
  readonly layer: SlideLayer;
  readonly id: string;
  readonly text: string;
  readonly runs: readonly SlideTextRun[];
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

/** Standalone retained object content; geometry is supplied by its parent. */
export interface SlideObjectViewState {
  readonly object: SlideObject;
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
  /** The brush colour. A theme colour or a light/dark pair is resolved when a
   *  stroke starts — pixels cannot hold a token — so each new stroke follows
   *  the current accent and mode. */
  readonly color: ThemeColor;
  readonly size: number;
}
export type SlidePaintLayerChange = Omit<SlidePaintChange, "layer">;
