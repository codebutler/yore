// Canvas mode's browser realization (`?renderer=skia`): the whole desktop in
// one CanvasKit canvas. The composition root calls this; the DOM mechanics
// stay in renderer/dom, as for the DOM renderer's own bootstrap.
import { createBrowserSkiaDesktop, type BrowserSkiaDesktop } from "./dom/browser-skia-desktop.ts";

export type { BrowserSkiaDesktop, BrowserSkiaDesktopInput } from "./dom/browser-skia-desktop.ts";

/** Build the page's canvas desktop: CanvasKit, the core fonts, the Skia
 * desktop environment and the DOM input adapter, not yet attached. */
export function bootstrapCanvasDesktop(): Promise<BrowserSkiaDesktop> {
  return createBrowserSkiaDesktop();
}
