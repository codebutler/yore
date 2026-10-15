import type { WidgetKind } from "../../platform/renderer/types.ts";

/** Kinds whose press is the control's own gesture: clicking, toggling,
 *  scrubbing, choosing, selecting text, or the window frame's own buttons and
 *  grip. A press on one never starts a drag of anything around it — the
 *  window frame (a drag-anywhere or titlebar-less window) or a widget drag
 *  (a reorderable tab, a draggable header). The kernel marks every widget of
 *  these kinds `interactions.dragBlock`, the same flag `Widget.noDrag()` sets
 *  on any other widget, and each renderer reads only that flag. A widget
 *  with an `onDrag` handler gets it too (widget-kernel.ts `#on`): its drag
 *  is the press's gesture, so the window does not move along with it.
 *
 *  The DOM renderer used to keep its own selector list
 *  (`input,textarea,button,select,[contenteditable]`) and Skia a kind list
 *  that left out the code and rich-text editors, so a drag-anywhere window
 *  moved when the user selected text in one on Skia (audit B7). Both lists
 *  named `select`, which the toolkit's `Select` never was: it is a `box`, so
 *  it marks itself with `noDrag()`. */
const POINTER_OWNING_KINDS: ReadonlySet<WidgetKind> = new Set<WidgetKind>([
  "button",
  "checkbox",
  "radio",
  "slider",
  "text-field",
  "text-area",
  "code-editor",
  "rich-text-editor",
  "terminal-surface",
  "window-close",
  "window-minimize",
  "window-maximize",
  "window-collapse",
  "window-resize",
]);

/** Whether a widget of this kind owns the pointer (see above). */
export function ownsPointer(kind: WidgetKind): boolean {
  return POINTER_OWNING_KINDS.has(kind);
}
