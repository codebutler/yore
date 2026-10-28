import { Icon } from "../widgets/icon.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

/**
 * Document icon used inside the window title pill: a proxy for the window's
 * file. A press on it never moves the window (it is drag-blocking, so the
 * frame leaves it to the file drag the window system installs); the
 * `windowTitleIcon` marker lets both renderers report a right-click on it as
 * the icon's. The Window routes its presses (`Window.#wireTitle`).
 */
export class WindowTitleIcon extends Icon {
  constructor(name: string) {
    super(name.replace(/^px-/, ""));
    widgetKernel(this.noDrag()).content({ windowTitleIcon: true });
  }
}
