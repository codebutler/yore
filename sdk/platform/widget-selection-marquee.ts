// Renderer-owned mount and coordinate projection for the widget selection
// marquee. Native icon-grid owners receive values, never the realized node.

import type { WidgetNode } from "../gui/widget-kernel.ts";
import { DomWidgetRenderer } from "./renderer/dom-renderer.ts";

export interface SelectionMarqueeMount {
  origin(): { left: number; top: number; scrollLeft: number; scrollTop: number };
  dispose(): void;
}

export function mountWidgetSelectionMarquee(
  root: WidgetNode,
  parent: HTMLElement,
): SelectionMarqueeMount {
  const mounted = root.mount(new DomWidgetRenderer(), parent);
  const matches = parent.querySelectorAll<HTMLElement>(
    ':scope > [data-yore-system="selection-marquee"]',
  );
  const element = matches.item(matches.length - 1);
  if (!element) {
    mounted.dispose();
    throw new Error("selection marquee was not realized");
  }

  return {
    origin() {
      const host =
        element.offsetParent instanceof HTMLElement ? element.offsetParent : document.body;
      const bounds = host.getBoundingClientRect();
      return {
        left: bounds.left,
        top: bounds.top,
        scrollLeft: host.scrollLeft,
        scrollTop: host.scrollTop,
      };
    },
    dispose() {
      mounted.dispose();
    },
  };
}
