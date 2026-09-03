import { Widget } from "../legacy/widget.ts";

/** Native title pill used by WindowSurface's titlebar. */
export class WindowTitle extends Widget {
  constructor() {
    super("yore-title");
  }

  documentTitle(): this {
    this.node.setAttribute("data-document-title", "");
    return this;
  }
}
