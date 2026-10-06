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
  const result = replaceRichRange(
    base.current.root,
    { from: selection.anchor, to: selection.focus },
    [richTextLeaf(text)],
    options.offsets,
  );
  if (!result.inserted) throw new Error("Rich composition lost its inserted text span");
  const document = transactRichDocument(
    base,
    {
      baseRevision: base.revision,
      label: "Composition",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: base.current.root.childNodes.length,
          children: result.root.childNodes,
        },
      ],
      selection: {
        anchor: result.inserted.start + start,
        focus: result.inserted.start + start + length,
      },
    },
    options,
  );
  return Object.freeze({ document, text, range: Object.freeze(result.inserted) });
}
