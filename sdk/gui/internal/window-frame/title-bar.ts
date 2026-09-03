import { Widget } from "../legacy/widget.ts";
import { listenDelegated } from "./support.ts";

/** Native titlebar widget and its collapse gesture wiring. */
export class WindowTitleBar extends Widget {
  constructor() {
    super("yore-titlebar");
  }

  onCollapseDoubleClick(fn: () => void): this {
    return this.own(
      listenDelegated(this.node, "dblclick", (target) => {
        if (
          !target.closest(
            ":is(yore-close, yore-minimize, yore-maximize, yore-collapse), [data-document-title]",
          )
        )
          fn();
      }),
    );
  }
}
