// Renderer-neutral mount capability for standalone widget roots.
//
// A renderer installs the concrete host operation at its boundary. Callers
// receive only a disposer and never handle the renderer target or its native
// representation.

import type { Dispose, WidgetNode } from "../gui/widget-kernel.ts";

export type WidgetMount = (root: WidgetNode) => Dispose;

let mount: WidgetMount | null = null;

export function registerWidgetMount(value: WidgetMount): Dispose {
  const previous = mount;
  mount = value;
  return () => {
    if (mount === value) mount = previous;
  };
}

export function mountWidget(root: WidgetNode): Dispose {
  if (!mount) throw new Error("widget renderer is not available");
  return mount(root);
}
