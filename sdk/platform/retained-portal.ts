// Renderer-owned mount target for retained global overlays that do not belong
// to an application window (notifications, screen-level transient chrome).

import type { Dispose, WidgetNode } from "../gui/retained.ts";
import { DomWidgetRenderer } from "./renderer/dom-renderer.ts";

export function mountRetainedToDocumentBody(root: WidgetNode): Dispose {
  const mounted = root.mount(new DomWidgetRenderer(), document.body);
  return () => mounted.dispose();
}
