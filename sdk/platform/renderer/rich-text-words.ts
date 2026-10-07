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
const space = /^\s+$/u;

interface Run {
  readonly start: number;
  readonly end: number;
  readonly space: boolean;
}

function wordRuns(text: string): Run[] {
  return [...words.segment(text)].map((segment) => ({
    start: segment.index,
    end: segment.index + segment.segment.length,
    space: space.test(segment.segment),
  }));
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
    const boundaries = [0, ...[...graphemes.segment(text)].map((g) => g.index + g.segment.length)];
    if (direction > 0) return boundaries.find((value) => value > offset) ?? null;
    for (let index = boundaries.length - 1; index >= 0; index--)
      if (boundaries[index] < offset) return boundaries[index];
    return null;
  }
  const runs = wordRuns(text);
  if (direction > 0) {
    for (const run of runs) if (run.end > offset && !run.space) return run.end;
    return null;
  }
  for (let index = runs.length - 1; index >= 0; index--) {
    const run = runs[index];
    if (run.start < offset && !run.space) return run.start;
  }
  return null;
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
  const text = source.paragraphs[position.block].source.text;
  const runs = wordRuns(text);
  const run =
    runs.find((value) => value.start <= position.offset && position.offset < value.end) ??
    runs[runs.length - 1];
  if (!run) return { anchor: point, focus: point };
  return {
    anchor: source.point({ block: position.block, offset: run.start }, 1),
    focus: source.point({ block: position.block, offset: run.end }, -1),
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
  const text = source.paragraphs[position.block].source.text;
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
