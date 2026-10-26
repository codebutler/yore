import { Style } from "../style.ts";
import { accentColor, Widget } from "../widgets/widget.ts";

/** Semantic title pill realized by the frame renderer. */
export class WindowTitle extends Widget {
  constructor() {
    super("window-title");
  }

  /** A title that opens the window's Command Palette when pressed: an app
   *  window's (a dialog's stays plain). The `documentTitle` content marker
   *  tells the renderers it is pressable — a titlebar press on it that never
   *  becomes a drag is reported as a press, and a double-click on it renames
   *  rather than rolling the window up. */
  pressable(): this {
    return this.content({ documentTitle: true })
      .cursor("pointer")
      .hover(new Style().background(accentColor(0.15)))
      .active(new Style().background(accentColor(0.25)))
      .onPressEvent(() => undefined);
  }
}
