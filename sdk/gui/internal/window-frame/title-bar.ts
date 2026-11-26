import { Style } from "../style.ts";
import { Widget } from "../widgets/widget.ts";

/** Semantic titlebar widget. */
export class WindowTitleBar extends Widget {
  /** Whether a press on the bar moves the window. */
  readonly drags: boolean;

  constructor(options: { drag?: boolean } = {}) {
    super("window-titlebar");
    this.drags = options.drag !== false;
    this.ownsTouch();
    if (options.drag === false) this.cursor("default");
    else this.cursor("grab").paintState("pressed", new Style().cursor("grabbing"));
  }
}
