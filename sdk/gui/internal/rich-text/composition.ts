import {
  richTypingFontAttributes,
  type RichTypingFont,
} from "../../../platform/renderer/rich-text-style.ts";
import type { RichHtmlNode } from "./html.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import { richTreePoint } from "./selection.ts";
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
  const insertion: RichHtmlNode = Object.keys(attributes).length
    ? {
        nodeType: 1,
        namespace: "http://www.w3.org/1999/xhtml",
        tagName: "SPAN",
        attributes,
        childNodes: [candidate],
      }
    : candidate;
  const caret =
    selection.anchor === selection.focus ? base.current.treeSelection?.focus : undefined;
  const result = replaceRichRange(
    base.current.root,
    { from: selection.anchor, to: selection.focus },
    [insertion],
    options.offsets,
    "start",
    caret
      ? { node: resolveRichTreePoint(base.current.root, caret), offset: caret.offset }
      : undefined,
  );
  if (!result.inserted) throw new Error("Rich composition lost its inserted text span");
  const inserted = result.copyOf(candidate);
  if (!inserted) throw new Error("Rich composition lost its candidate node");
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
          children: result.root.childNodes,
        },
      ],
      treeSelection: {
        anchor: richTreePoint(result.root, inserted, start),
        focus: richTreePoint(result.root, inserted, start + length),
      },
      selection: {
        anchor: result.inserted.start + start,
        focus: result.inserted.start + start + length,
      },
    },
    options,
  );
  return Object.freeze({ document, text, range: Object.freeze(result.inserted) });
}
