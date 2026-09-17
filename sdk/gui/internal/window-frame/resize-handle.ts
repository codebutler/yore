import { Widget } from "../../widgets/widget.ts";

/** Semantic resize affordance at the lower-right corner of a frame. */
export class WindowResizeHandle extends Widget {
  constructor() {
    super("window-resize");
    this.touchAction("none");
  }
}
