// A card stack as values: what Slide's player shows and its designer edits.
//
// The player (`Slide`) and the designer's views (`SlideObjectView`,
// `SlidePaintLayer`) are compositions of ordinary toolkit widgets — text,
// buttons, images, vector shapes and a pixel canvas — so no renderer knows
// what a card is (renderer-boundary audit A2).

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

/** A text object's edit, reported when in-place editing ends. */
export interface SlideTextEdit {
  /** The object's id. */
  readonly id: string;
  /** Its text, plain. */
  readonly text: string;
  /** Its text in styled stretches. */
  readonly runs: readonly SlideTextRun[];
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
