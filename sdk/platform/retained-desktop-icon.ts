// Renderer-owned bridge for the desktop's remaining native icon container.
// The shell supplies its existing icon owner; it never receives the label node.

import type { Dispose, RetainedNode } from "../gui/retained.ts";
import { DomRetainedRenderer } from "./renderer/dom-renderer.ts";

export function mountRetainedDesktopIconLabel(root: RetainedNode, icon: HTMLElement): Dispose {
  const mounted = root.mount(new DomRetainedRenderer(), icon);
  return () => mounted.dispose();
}
