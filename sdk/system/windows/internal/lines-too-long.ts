import { Window } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { alertDialog } from "../../dialog.ts";

let saying = false;

/** Says that a text widget did not take an edit, on the widget's window. A held
 *  key asks for it many times: it is said once. */
export async function sayLinesTooLong(at: WidgetNode): Promise<void> {
  if (saying) return;
  saying = true;
  try {
    let node: WidgetNode | null = at;
    while (node && !(node instanceof Window)) node = node.parent;
    await alertDialog("Nothing was changed. Use shorter lines.", {
      title: "Line Too Long",
      ...(node ? { parent: node } : {}),
    });
  } finally {
    saying = false;
  }
}
