// Word and paragraph steps and ranges over a rich document's text, shared by
// every renderer so that keyboard word movement and double/triple-click
// selection mean the same thing on each. Measured against Chromium on macOS
// (`selection.modify`): a word step moves to the far edge of the next run of
// non-space text, punctuation counting as its own run; white space is skipped.

import { richBlockFlow } from "./rich-block-flow.ts";
import { compareRichTreePoints, RichDocumentSource } from "./rich-document-source.ts";
import type {
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
} from "./rich-text-contract.ts";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });

function containing(segments: Intl.Segments, text: string, offset: number) {
  // Probe inside a supplementary code point. Bun/JSC's containing() at its
  // leading surrogate can include the preceding segment; the trailing unit
  // belongs to exactly the same code point and preserves full Unicode context.
  return segments.containing((text.codePointAt(offset) ?? 0) > 0xffff ? offset + 1 : offset);
}

/** The next caret offset in `text` one grapheme or word away, or null at the
 * edge (the caller crosses into the neighbouring paragraph). */
export function richTextStep(
  text: string,
  offset: number,
  direction: -1 | 1,
  granularity: "character" | "word",
): number | null {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length)
    throw new RangeError("Rich text step is outside its text");
  if (granularity === "character") {
    // containing() retains the full Unicode context without allocating an
    // object for every preceding grapheme on each arrow key.
    const segment = containing(graphemes.segment(text), text, direction > 0 ? offset : offset - 1);
    return segment ? segment.index + (direction > 0 ? segment.segment.length : 0) : null;
  }
  // Skip whitespace in the engine rather than walking a potentially huge
  // sequence of separate newline/control segments in JavaScript.
  const remaining =
    direction > 0 ? text.slice(offset).trimStart() : text.slice(0, offset).trimEnd();
  if (!remaining.length) return null;
  const at = direction > 0 ? text.length - remaining.length : remaining.length - 1;
  const segment = containing(words.segment(text), text, at);
  if (!segment) throw new Error("Word segment is missing at an in-bounds text offset");
  return segment.index + (direction > 0 ? segment.segment.length : 0);
}

/** The word (or run of white space or punctuation) under a point, as a
 * double-click selects it. */
export function richWordSelection(
  root: RichTextTreeNode,
  point: RichTextTreePoint,
  isEmbed: (node: RichTextTreeNode) => boolean,
): RichTextTreeSelection {
  const source = new RichDocumentSource(richBlockFlow(root, isEmbed), isEmbed);
  const position = source.position(point, 1);
  const paragraph = source.paragraphs[position.block];
  if (!paragraph) throw new RangeError(`Rich text block ${String(position.block)} is out of range`);
  const text = paragraph.source.text;
  const run = containing(words.segment(text), text, Math.min(position.offset, text.length - 1));
  if (!run) return { anchor: point, focus: point };
  return {
    anchor: source.point({ block: position.block, offset: run.index }, 1),
    focus: source.point({ block: position.block, offset: run.index + run.segment.length }, -1),
  };
}

/** The whole paragraph under a point, as a triple-click selects it. */
export function richParagraphSelection(
  root: RichTextTreeNode,
  point: RichTextTreePoint,
  isEmbed: (node: RichTextTreeNode) => boolean,
): RichTextTreeSelection {
  const source = new RichDocumentSource(richBlockFlow(root, isEmbed), isEmbed);
  const position = source.position(point, 1);
  const paragraph = source.paragraphs[position.block];
  if (!paragraph) throw new RangeError(`Rich text block ${String(position.block)} is out of range`);
  const text = paragraph.source.text;
  return {
    anchor: source.point({ block: position.block, offset: 0 }, 1),
    focus: source.point({ block: position.block, offset: text.length }, -1),
  };
}

/** The selection a pointer gesture makes as it moves. `origin` is what the
 * press selected: a caret (whose anchor may be an extended selection's, for
 * Shift), a word or a paragraph. Past a word or paragraph, its far edge stays
 * selected and the selection follows the pointer. */
export function richGestureSelection(
  origin: RichTextTreeSelection,
  hit: RichTextTreePoint,
): RichTextTreeSelection {
  const order = compareRichTreePoints(origin.anchor, origin.focus);
  if (order === 0) return { anchor: origin.anchor, focus: hit };
  const start = order < 0 ? origin.anchor : origin.focus;
  const end = order < 0 ? origin.focus : origin.anchor;
  if (compareRichTreePoints(hit, start) < 0) return { anchor: end, focus: hit };
  if (compareRichTreePoints(hit, end) > 0) return { anchor: start, focus: hit };
  return { anchor: start, focus: end };
}
