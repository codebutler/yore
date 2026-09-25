import { WINDOW_BODY_LAYOUT } from "../../../platform/renderer/frame-defaults.ts";
import { Widget } from "./widget.ts";

/** Isolated application-content host owned by a semantic Window. */
export class WindowBody extends Widget {
  constructor() {
    super("window-body");
    this.layout(WINDOW_BODY_LAYOUT).relative().clip();
  }
}
