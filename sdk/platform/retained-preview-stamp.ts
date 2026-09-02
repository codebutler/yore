// Renderer-owned desktop placement for the retained PR-preview watermark.

import type { Dispose, WidgetNode } from "../gui/retained.ts";
import { DomWidgetRenderer } from "./renderer/dom-renderer.ts";

export function mountRetainedPreviewStamp(root: WidgetNode): Dispose {
  const mounted = root.mount(new DomWidgetRenderer(), document.body);
  const element = document.getElementById("preview-stamp");
  if (!(element instanceof HTMLElement)) {
    mounted.dispose();
    throw new Error("retained preview stamp was not realized");
  }

  const screen = document.getElementById("yore-screen");
  const content = document.getElementById("content");
  if (screen && content && content.parentNode === screen) screen.insertBefore(element, content);
  else if (screen) screen.append(element);

  let removeResize: Dispose | null = null;
  if (document.documentElement.dataset.htmlCanvasHosts) {
    const computed = getComputedStyle(element);
    const left = parseFloat(computed.left) || 0;
    const bottom = parseFloat(computed.bottom) || 0;
    const place = (): void => {
      element.style.left = `${left}px`;
      element.style.bottom = "auto";
      element.style.top = `${Math.max(0, (window.innerHeight || 0) - bottom - element.offsetHeight)}px`;
    };
    place();
    window.addEventListener("resize", place);
    removeResize = () => window.removeEventListener("resize", place);
  }

  return () => {
    removeResize?.();
    mounted.dispose();
  };
}
