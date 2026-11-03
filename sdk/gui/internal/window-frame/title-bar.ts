import { Style } from "../style.ts";
import { Widget } from "../widgets/widget.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import type { WidgetId, WidgetKind } from "../../../platform/renderer/types.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

const WINDOW_CONTROL_KINDS = new Set<WidgetKind>([
  "window-close",
  "window-minimize",
  "window-maximize",
  "window-collapse",
]);

/** Semantic titlebar widget and its collapse gesture wiring. */
export class WindowTitleBar extends Widget {
  constructor(options: { drag?: boolean } = {}) {
    super("window-titlebar");
    this.ownsTouch();
    if (options.drag === false) this.cursor("default");
    else this.cursor("grab").paintState("pressed", new Style().cursor("grabbing"));
  }

  onCollapseDoubleClick(fn: () => void): this {
    return this.onDoubleClick(({ id }) => {
      for (let target = this.#find(id); target && target !== this; target = target.parent) {
        if (
          WINDOW_CONTROL_KINDS.has(target.kind) ||
          widgetKernel(target).state.content.documentTitle
        )
          return;
      }
      fn();
    });
  }

  #find(id: WidgetId): WidgetNode | null {
    if (this.id === id) return this;
    const pending = [...this.childNodes];
    while (pending.length) {
      const candidate = pending.pop()!;
      if (candidate.id === id) return candidate;
      pending.push(...candidate.childNodes);
    }
    return null;
  }
}
