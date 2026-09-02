// Renderer-owned bridge for the desktop's remaining native icon container.
// The shell supplies its existing icon owner; it never receives the label node.

import type { Dispose, WidgetNode } from "../gui/retained.ts";
import { DomWidgetRenderer } from "./renderer/dom-renderer.ts";

export function mountRetainedDesktopIconLabel(root: WidgetNode, icon: HTMLElement): Dispose {
  const mounted = root.mount(new DomWidgetRenderer(), icon);
  return () => mounted.dispose();
}
