import { Style } from "../style.ts";
import { accentColor, Widget } from "../widgets/widget.ts";

/** Semantic title pill realized by the frame renderer. */
export class WindowTitle extends Widget {
  constructor() {
    super("window-title");
  }

  documentTitle(): this {
    return this.content({ documentTitle: true })
      .cursor("pointer")
      .hover(new Style().background(accentColor(0.15)))
      .active(new Style().background(accentColor(0.25)))
      .onPressEvent(() => undefined);
  }
}
