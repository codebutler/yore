import { Widget } from "../../widgets/widget.ts";

/** Native title pill used by WindowSurface's titlebar. */
export class WindowTitle extends Widget {
  constructor() {
    super("window-title");
  }

  documentTitle(): this {
    return this.content({ documentTitle: true })
      .noDrag()
      .onPress(() => undefined);
  }
}
