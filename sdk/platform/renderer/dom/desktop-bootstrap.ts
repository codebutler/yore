// Browser realization for page-level desktop bootstrap details.

/** Fill native hover titles for legacy grid highlights that do not provide one. */
/** Re-measure permanent canvas hosts after the desktop tree is mounted. */
export function notifyDesktopHostLayoutChanged(): void {
  // Retained root mounting already invalidates layout. This refresh is solely
  // for browser html-in-canvas hosts whose absolute pins depend on DOM boxes.
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (document.documentElement.dataset.htmlCanvasHosts) window.dispatchEvent(new Event("resize"));
}

/** Publish the browser font-ready presentation gate after document fonts settle. */
export function installFontReadyReveal(onReady: () => void): void {
  // DOM boot adopts this surface (and clears its early-only id). Canvas boot
  // mounts a retained curtain instead, so retire the unclaimed DOM surface.
  document.getElementById("yore-boot")?.remove();
  void document.fonts.ready.then(() => {
    const content = document.getElementById("content");
    content?.classList.add("fonts-loaded");
    if (content) content.style.opacity = "1";
    requestAnimationFrame(onReady);
  });
}

/** Whether the desktop has crossed its font-ready reveal gate. */
export function desktopFontsLoaded(): boolean {
  return document.getElementById("content")?.classList.contains("fonts-loaded") ?? false;
}
