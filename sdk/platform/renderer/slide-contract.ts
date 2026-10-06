// Renderer-neutral contract for Slide content.
//
// `Slide` is the player (in-window Play, Present, PDF); authoring is the
// DesignSurface composition over `SlideObjectView` + `SlidePaintLayer`. The
// application supplies closed value documents and receives semantic edits;
// no native nodes or selectors cross this boundary.

import type { ThemeColor } from "./types.ts";

/** `"present"`: the stack plays (buttons follow links); `"author"`: a card shown still. */
export type SlideMode = "author" | "present";
/** Where an object lives: on its card, or on the background cards share. */
export type SlideLayer = "card" | "background";
export type SlidePaintTool = "pencil" | "brush" | "eraser" | "line" | "rect" | "ellipse" | "fill";

/** A stretch of a text object's text in one style. */
export interface SlideTextRun {
  /** The characters. */
  readonly text: string;
  /** Bold. */
  readonly bold?: boolean;
  /** Italic. */
  readonly italic?: boolean;
  /** Underlined. */
  readonly underline?: boolean;
}

interface SlideObjectBase {
  /** Unique on its card or background. */
  readonly id: string;
  /** Its left edge on the card, px. */
  readonly x: number;
  /** Its top edge on the card, px. */
  readonly y: number;
  /** Its width, px. */
  readonly width: number;
  /** Its height, px. */
  readonly height: number;
}

/** One thing on a card or background: text, a button, an image or a shape
 *  (`kind` says which). */
export type SlideObject =
  | (SlideObjectBase & {
      /** What it is: "text", "button", "image" or "shape". */
      readonly kind: "text";
      /** Its text, plain. */
      readonly text: string;
      /** Its text in styled stretches (none: all plain). */
      readonly runs?: readonly SlideTextRun[];
    })
  | (SlideObjectBase & {
      /** What it is: "text", "button", "image" or "shape". */
      readonly kind: "button";
      /** What the button says. */
      readonly label: string;
    })
  | (SlideObjectBase & {
      /** What it is: "text", "button", "image" or "shape". */
      readonly kind: "image";
      /** The picture's URL (a data URL or a file's). */
      readonly src: string;
      /** What the picture shows, for whoever cannot see it. */
      readonly alt: string;
    })
  | (SlideObjectBase & {
      /** What it is: "text", "button", "image" or "shape". */
      readonly kind: "shape";
      /** Which shape. */
      readonly shape: "rect" | "ellipse" | "line";
      /** `Color` text (`accent`, `#336699`, `#336699/#88aadd`); a theme
       *  colour or a pair stays live, following the accent and mode. */
      readonly stroke: string;
      /** The outline's width, px. */
      readonly strokeWidth: number;
      /** `Color` text, or `none`. */
      readonly fill: string;
    });

/** What several cards share, drawn under them. */
export interface SlideBackground {
  /** What cards name it by. */
  readonly id: string;
  /** Its painting, as a PNG data URL (none: blank). */
  readonly paint?: string;
  /** Its objects, back to front. */
  readonly objects: readonly SlideObject[];
}

/** One card of a stack. */
export interface SlideCard {
  /** Unique in the stack. */
  readonly id: string;
  /** The background it is drawn over. */
  readonly backgroundId: string;
  /** Its painting, as a PNG data URL (none: blank). */
  readonly paint?: string;
  /** How it comes in when played ("none", "dissolve", "wipe-left"…). */
  readonly transition: string;
  /** Its objects, back to front. */
  readonly objects: readonly SlideObject[];
}

/** A stack of cards: what a Slide shows. */
export interface SlideDocument {
  /** The format's version (1). */
  readonly version: number;
  /** A card's width, px. */
  readonly width: number;
  /** A card's height, px. */
  readonly height: number;
  /** The backgrounds cards are drawn over. */
  readonly backgrounds: readonly SlideBackground[];
  /** The cards, in order. */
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

/** A linked object pressed while the stack plays. */
export interface SlidePlayLink {
  /** The object's id. */
  readonly id: string;
  /** Whether it is on the card or its background. */
  readonly layer: SlideLayer;
}

/** The presentation moved. */
export interface SlidePlayNavigation {
  /** The card it shows now (0 is the first). */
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
