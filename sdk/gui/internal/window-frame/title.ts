import { Widget } from "../../widgets/widget.ts";

/** Semantic title pill realized by the frame renderer. */
export class WindowTitle extends Widget {
  constructor() {
    super("window-title");
  }

  documentTitle(): this {
    return this.content({ documentTitle: true })
      .cursor("pointer")
      .onPress(() => undefined);
  }
}
