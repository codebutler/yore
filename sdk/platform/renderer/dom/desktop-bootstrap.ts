// Browser realization for page-level desktop bootstrap details.

/** Fill native hover titles for legacy grid highlights that do not provide one. */
export function prepareGridHighlightTitles(): void {
  // Retained hosts own semantic hover presentation, not DOM title attributes.
  if (typeof document === "undefined") return;
  document.querySelectorAll<HTMLElement>(".grid-highlight").forEach((element) => {
    if (element.title) return;
    const title = element.querySelector(".card-title")?.textContent;
    if (title) element.title = title;
  });
}

/** Re-measure permanent canvas hosts after the desktop tree is mounted. */
export function notifyDesktopHostLayoutChanged(): void {
  // Retained root mounting already invalidates layout. This refresh is solely
  // for browser html-in-canvas hosts whose absolute pins depend on DOM boxes.
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (document.documentElement.dataset.htmlCanvasHosts) window.dispatchEvent(new Event("resize"));
}

/** Publish the browser font-ready presentation gate after document fonts settle. */
export function installFontReadyReveal(onReady: () => void): void {
  void document.fonts.ready.then(() => {
    document.getElementById("content")?.classList.add("fonts-loaded");
    setTimeout(onReady, 500);
  });
}

/** Whether the desktop has crossed its font-ready reveal gate. */
export function desktopFontsLoaded(): boolean {
  return document.getElementById("content")?.classList.contains("fonts-loaded") ?? false;
}
