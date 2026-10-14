// Dragging selected text to another place in the document, the editing half
// of text drag and drop: the selection's content goes in at the drop point
// (as a paste of the document's own markup, so marks, links and colours
// travel with it) and, for a move, leaves where it was. One undo step,
// "Drop", with the dropped content selected, as a browser leaves it. The
// renderers only find the drop point and draw it; the rule is here.
import { richInnerHtml } from "../../../platform/renderer/rich-text-html.ts";
import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import { cloneRichInlineContext } from "./clipboard.ts";
import { deleteRichDocument } from "./deletion.ts";
import {
  pasteRichDocument,
  selectRichDocument,
  transactRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
} from "./document.ts";
import { richSelectionPoints } from "./selection.ts";

/** Moves (or, with `copy`, copies) the selection to offset `target`. A move
 *  onto the selection itself changes nothing, as in a browser. */
export function moveRichSelection(
  state: RichDocumentState,
  command: { readonly target: number; readonly copy: boolean },
  options: RichDocumentOptions,
): RichDocumentState {
  const length = (value: RichDocumentState) =>
    buildOffsetMap(value.current.root, options.offsets).length;
  const { anchor, focus } = state.current.selection;
  const from = Math.min(anchor, focus),
    to = Math.max(anchor, focus);
  if (from === to) throw new Error("Moving text requires a nonempty selection");
  const total = length(state);
  const { target, copy } = command;
  if (!Number.isInteger(target) || target < 0 || target > total)
    throw new Error("Rich drop target is outside the document");
  if (!copy && target >= from && target <= to) return state;

  const points =
    state.current.treeSelection ??
    richSelectionPoints(state.current.root, state.current.selection, options.offsets);
  const html = richInnerHtml(cloneRichInlineContext(state.current.root, points, options.offsets));

  // Insert first: offsets before the source stay where they are.
  let next = selectRichDocument(state, state.revision, { anchor: target, focus: target }, options);
  next = pasteRichDocument(next, { type: "html", html }, options);
  const inserted = length(next) - total;
  let end = next.current.selection.focus;
  let start = end - inserted;
  if (!copy) {
    const shift = target < from ? inserted : 0;
    next = selectRichDocument(
      next,
      next.revision,
      { anchor: from + shift, focus: to + shift },
      options,
    );
    const before = length(next);
    next = deleteRichDocument(next, 1, options, "Cut");
    const removed = before - length(next);
    if (target > to) {
      start -= removed;
      end -= removed;
    }
  }
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Drop",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: next.current.root.childNodes,
        },
      ],
      selection: { anchor: start, focus: end },
    },
    options,
  );
}
