// Each rich-text profile's page look, as values both renderers read: the DOM
// recipe writes them as its content CSS, and the Skia profile compiler lays
// the document out with them. Pure data.

import type { RichTextProfile } from "./rich-text-contract.ts";

/** A profile's body type and the space around its text. */
export interface RichTextProfileLook {
  /** The body's font families, in CSS order. */
  readonly fontFamily: string;
  /** The family the document's own `font-family: initial` means. */
  readonly initialFamily: string;
  /** The body's first family, as a native renderer finds it: a system
   *  family by name, or (`role`) the desktop's bundled face for that role. */
  readonly nativeFamily: { readonly name: string; readonly role?: "ui" };
  /** The body's size, px. */
  readonly size: number;
  /** The body's line height, a multiple of its size. */
  readonly lineHeight: number;
  /** The space between the editor's edge and its text, px. */
  readonly padding: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
  /** How the profile prints, when it prints differently: its body type, and
   *  no padding (the page's margins take its place). */
  readonly print?: { readonly size: number; readonly lineHeight: number };
}

export const RICH_TEXT_PROFILE_LOOKS: Readonly<Record<RichTextProfile, RichTextProfileLook>> = {
  // Page: a serif page with generous margins.
  "word-processor": {
    fontFamily: "'Times New Roman', Times, serif",
    initialFamily: "serif",
    nativeFamily: { name: "Times New Roman" },
    size: 14,
    lineHeight: 1.5,
    padding: { top: 16, right: 20, bottom: 16, left: 20 },
    // A 12pt body on paper.
    print: { size: 16, lineHeight: 1.5 },
  },
  // A text box on a card (Slide): the desktop's UI type, edited where it sits.
  "text-box": {
    fontFamily: "'VT323', 'Dotto Emoji', monospace",
    initialFamily: "monospace",
    nativeFamily: { name: "VT323", role: "ui" },
    size: 14,
    lineHeight: 1.3,
    padding: { top: 4, right: 6, bottom: 4, left: 6 },
  },
};

/** The word processor's (Page's) blocks, as values both renderers read: the
 *  DOM writes them as the editor's content CSS (dom/rich-text-recipes.ts),
 *  Skia lays the document out with them (skia-rich-profile.ts). Margins are
 *  in em of the block's own size, padding and rules in px. */
export const RICH_TEXT_PAGE_BLOCKS = {
  heading: {
    sizes: { H1: 1.8, H2: 1.45, H3: 1.2 },
    margin: { top: 0.5, bottom: 0.3 },
    weight: 700,
  },
  quote: {
    margin: { top: 0.5, bottom: 0.5 },
    padding: { top: 4, right: 0, bottom: 4, left: 12 },
    rule: 3,
    ruleColor: { token: "accent", opacity: 0.4 },
    foreground: { token: "foreground", opacity: 0.7 },
  },
  code: {
    margin: { top: 0.5, bottom: 0.5 },
    padding: { top: 8, right: 10, bottom: 8, left: 10 },
    border: 1,
    borderColor: { token: "accent", opacity: 0.3 },
    background: { token: "accent", opacity: 0.06 },
    size: 13,
  },
  link: { token: "accent", opacity: 1 },
  /** A read-only document's wash over the window colour. */
  readOnlyWash: { token: "accent", opacity: 0.04 },
  /** An empty document's hint, shared by the DOM and Skia page editors. */
  placeholder: { text: "Start typing…", color: { token: "foreground", opacity: 0.45 } },
  /** Find's matches, and the current one (whose text takes the foreground). */
  findMatch: { token: "accent", opacity: 0.25 },
  findActive: { token: "accent", opacity: 0.5 },
  /** A selected object (clipart, a picture, fancy text): a dashed ring
   *  `width` px wide, `offset` px outside the art, corners `radius`. */
  selectedObject: { width: 2, offset: 2, radius: 2, color: { token: "accent", opacity: 1 } },
} as const;
