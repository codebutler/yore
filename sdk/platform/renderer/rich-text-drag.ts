// Text drag and drop inside a rich editor: the gesture's rules, shared by the
// DOM projection and the Skia port so both behave alike. A plain single press
// on selected text arms a drag; moving past the threshold starts it, and the
// release drops the selection where a caret would go. A press that never
// passes the threshold is a click: the caret goes where it pressed.
// Pure: the renderers supply hit testing and paint the drop caret.
import type { RichEditingCommand } from "./rich-editing-contract.ts";

/** The input type an accepted drop reports (Page names its step "Drop"). */
export const RICH_TEXT_DROP_INPUT_TYPE = "insertFromDrop";

/** How far (px) a press on selected text travels before it is a drag. */
export const RICH_TEXT_DRAG_THRESHOLD = 4;

/** Whether a press arms a text drag: a plain single press (no Shift) over
 *  the painted selection of a document that can be edited. */
export function armsRichTextDrag(press: {
  readonly clicks: number;
  readonly shift: boolean;
  readonly overSelection: boolean;
  readonly editable: boolean;
}): boolean {
  return press.clicks === 1 && !press.shift && press.overSelection && press.editable;
}

/** Whether a pointer that pressed at `from` has moved far enough to drag. */
export function pastRichTextDragThreshold(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= RICH_TEXT_DRAG_THRESHOLD;
}

/** A drop copies instead of moving while Option (Alt) or Ctrl is held, as
 *  macOS and Windows editors do. */
export function richTextDropCopies(modifiers: {
  readonly alt?: boolean;
  readonly ctrl?: boolean;
}): boolean {
  return !!(modifiers.alt || modifiers.ctrl);
}

/** The command a drop at `target` sends, or null when nothing would change
 *  (a move onto the selection itself). */
export function richTextDropCommand(
  selection: { readonly anchor: number; readonly focus: number },
  target: number,
  copy: boolean,
): Extract<RichEditingCommand, { type: "move-selection" }> | null {
  const from = Math.min(selection.anchor, selection.focus),
    to = Math.max(selection.anchor, selection.focus);
  if (from === to) return null;
  if (!copy && target >= from && target <= to) return null;
  return { type: "move-selection", target, copy };
}
