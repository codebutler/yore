// Renderer-owned mount target for widget overlays that do not belong
// to an application window (notifications, screen-level transient chrome).

import type { Dispose, WidgetNode } from "../gui/widget-kernel.ts";
import { DomWidgetRenderer } from "./renderer/dom-renderer.ts";

export function mountWidgetToDocumentBody(root: WidgetNode): Dispose {
  const mounted = root.mount(new DomWidgetRenderer(), document.body);
  return () => mounted.dispose();
}
