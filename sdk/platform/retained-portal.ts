// Renderer-owned mount target for retained global overlays that do not belong
// to an application window (notifications, screen-level transient chrome).

import type { Dispose, RetainedNode } from "../gui/retained.ts";
import { DomRetainedRenderer } from "./renderer/dom-renderer.ts";

export function mountRetainedToDocumentBody(root: RetainedNode): Dispose {
  const mounted = root.mount(new DomRetainedRenderer(), document.body);
  return () => mounted.dispose();
}
