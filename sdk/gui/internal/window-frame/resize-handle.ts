import { Widget } from "../legacy/widget.ts";

/** Native resize affordance at the lower-right corner of a frame. */
export class WindowResizeHandle extends Widget {
  constructor() {
    super("yore-resize");
  }
}
