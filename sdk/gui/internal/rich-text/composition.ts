import {
  richTypingFontAttributes,
  type RichTypingFont,
} from "../../../platform/renderer/rich-text-style.ts";
import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";
import { richLookInEffect } from "../../../platform/renderer/rich-text-compact.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richTreePoint, richSelectionPoints } from "./selection.ts";
import { setRichInlineMark } from "./marks.ts";
import { replaceRichRange, richTextLeaf } from "./range.ts";
import {
  transactRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
} from "./document.ts";

/** Build each provisional update from the original committed selection, never
 * from the previous candidate. The caller publishes the preview but commits
 * its single history entry only on composition commit. */
export function previewRichComposition(
  base: RichDocumentState,
  text: string,
  start: number,
  length: number,
  options: RichDocumentOptions,
  typingFont: RichTypingFont = {},
  label = "Composition",
) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(length) ||
    start < 0 ||
    length < 0 ||
    start + length > text.length
  )
    throw new Error("Rich composition selection is outside provisional text");
  const selection = base.current.selection;
  const candidate = richTextLeaf(text);
  const attributes = richTypingFontAttributes(text.length ? typingFont : {});
  const caret =
    selection.anchor === selection.focus ? base.current.treeSelection?.focus : undefined;
  // A look switched on at the caret stays on while typing, but only its first
  // letter needs a SPAN: one inside the other for every letter would soon be
  // deeper than a document can be written.
  const insertion: RichHtmlNode =
    Object.keys(attributes).length &&
    !(caret && richLookInEffect(base.current.root, caret, attributes))
      ? {
          nodeType: 1,
          namespace: "http://www.w3.org/1999/xhtml",
          tagName: "SPAN",
          attributes,
          childNodes: [candidate],
        }
      : candidate;
  const result = replaceRichRange(
    base.current.root,
    { from: selection.anchor, to: selection.focus },
    [insertion],
    options.offsets,
    "start",
    caret
      ? { node: resolveRichTreePoint(base.current.root, caret), offset: caret.offset }
      : undefined,
    true,
  );
  if (!result.inserted) throw new Error("Rich composition lost its inserted text span");
  const from = result.placeOf(candidate, start);
  const to = result.placeOf(candidate, start + length);
  if (!from || !to) throw new Error("Rich composition lost its candidate node");
  let root = result.root;
  // Remove opposing semantic marks before adding one: sub/superscript are
  // exclusive and inherited wrappers must split around the inserted candidate.
  const marks = ["underline", "strikeThrough", "subscript", "superscript"] as const;
  for (const enabled of [false, true]) {
    for (const mark of marks) {
      if (text.length && typingFont[mark] === enabled)
        root = setRichInlineMark(
          root,
          { from: result.inserted.start, to: result.inserted.start + text.length },
          mark,
          enabled,
          options.offsets,
        );
    }
  }
  const nextSelection = {
    anchor: result.inserted.start + start,
    focus: result.inserted.start + start + length,
  };
  const treeSelection =
    root === result.root
      ? {
          anchor: richTreePoint(root, from.node, from.offset),
          focus: richTreePoint(root, to.node, to.offset),
        }
      : richSelectionPoints(root, nextSelection, options.offsets);
  const document = transactRichDocument(
    base,
    {
      baseRevision: base.revision,
      label,
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: base.current.root.childNodes.length,
          children: root.childNodes,
        },
      ],
      treeSelection,
      selection: nextSelection,
    },
    options,
  );
  return Object.freeze({ document, text, range: Object.freeze(result.inserted) });
}
