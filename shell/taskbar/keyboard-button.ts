import { Style, accentColor, type Widget } from "../../sdk/gui/toolkit.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

/** Make a taskbar item a Tab stop that Enter and Space activate, as a
 *  button does. A press on the bar focuses the bar (or the item pressed), so
 *  Tab then walks Start, Quick Launch, the task buttons, the tray, the pager
 *  and the clock in order. */
export function taskbarButton<T extends Widget>(widget: T, activate: () => void): T {
  widgetKernel(widget).semantics({ role: "button", focusable: true, tabIndex: 0 });
  // A dotted rectangle inside the item, as a classic taskbar button shows it.
  widget.focusStyle(new Style().outline(accentColor(0.55), 1, -2, "dashed"));
  widgetKernel(widget).onKeyEvent((event) => {
    if (event.kind !== "down" || (event.key !== " " && event.key !== "Enter")) return;
    const { alt, ctrl, meta, shift } = event.modifiers;
    if (alt || ctrl || meta || shift) return;
    activate();
    return { type: "consume" };
  });
  return widget;
}
