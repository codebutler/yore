// Page's document vocabulary: the elements, attributes and style properties
// a word-processor document is made of. The Skia profile lays out exactly
// this and refuses anything else by name (`skia-rich-profile.ts`); a foreign
// paste is normalized into it in shared code, for both renderers
// (`rich-paste-normalize.ts`). Pure data.

import { richTextColorAttribute } from "./rich-text-color-value.ts";

export interface RichTextVocabulary {
  /** HTML element names, upper case. */
  readonly tags: ReadonlySet<string>;
  /** Attribute names, on any of them. */
  readonly attributes: ReadonlySet<string>;
  /** Inline style properties. */
  readonly properties: ReadonlySet<string>;
}

export const PAGE_VOCABULARY: RichTextVocabulary = {
  tags: new Set([
    "P",
    "DIV",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "UL",
    "OL",
    "LI",
    "BLOCKQUOTE",
    "PRE",
    "HR",
    "TABLE",
    "TBODY",
    "THEAD",
    "TFOOT",
    "TR",
    "TD",
    "TH",
    "SPAN",
    "BR",
    "B",
    "STRONG",
    "I",
    "EM",
    "U",
    "S",
    "STRIKE",
    "SUB",
    "SUP",
    "A",
    "FONT",
    "SMALL",
    "BIG",
  ]),
  properties: new Set([
    "font-family",
    "font-size",
    "font-style",
    "font-weight",
    "line-height",
    "color",
    "text-align",
    "text-decoration",
    "text-decoration-line",
    "background-color",
    "margin",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left",
  ]),
  attributes: new Set([
    "style",
    "align",
    "dir",
    "face",
    "size",
    "color",
    "href",
    "start",
    "reversed",
    "value",
    // A table cell that spans columns or rows (a spreadsheet's merged cells).
    "colspan",
    "rowspan",
    richTextColorAttribute,
  ]),
};

/** Attributes a loaded document may carry that change nothing Page lays out
 * or paints: the shared sanitizer keeps them, so the native profile carries
 * them rather than refusing the document. A paste still drops them (they
 * are not `PAGE_VOCABULARY`). Not `class`, `id` or `data-`: in the DOM those
 * can match the toolkit's own rules (`class="px-icon px-computer"` paints an
 * icon). `title` is the browser's own hover tooltip in the DOM; the Skia
 * renderer shows none. */
export const INERT_ATTRIBUTES: ReadonlySet<string> = new Set(["title", "lang", "translate"]);
