import { accentColor, Widget } from "../../widgets/widget.ts";

/** Semantic title pill realized by the frame renderer. */
export class WindowTitle extends Widget {
  constructor() {
    super("window-title");
  }

  documentTitle(): this {
    return this.content({ documentTitle: true })
      .cursor("pointer")
      .hover((style) => style.bg(accentColor(0.15)))
      .active((style) => style.bg(accentColor(0.25)))
      .onPress(() => undefined);
  }
}
