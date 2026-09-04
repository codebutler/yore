// Browser realization for page-level desktop bootstrap details.

/** Fill native hover titles for legacy grid highlights that do not provide one. */
export function prepareGridHighlightTitles(): void {
  document.querySelectorAll<HTMLElement>(".grid-highlight").forEach((element) => {
    if (element.title) return;
    const title = element.querySelector(".card-title")?.textContent;
    if (title) element.title = title;
  });
}

/** Re-measure permanent canvas hosts after the desktop tree is mounted. */
export function notifyDesktopHostLayoutChanged(): void {
  if (document.documentElement.dataset.htmlCanvasHosts) window.dispatchEvent(new Event("resize"));
}

/** Reveal the desktop and any boot windows only after document fonts settle. */
export function installFontReadyReveal(): void {
  void document.fonts.ready.then(() => {
    document.getElementById("content")?.classList.add("fonts-loaded");
    setTimeout(() => {
      document
        .querySelectorAll(".yore-window.fade-in")
        .forEach((element) => element.classList.add("visible"));
    }, 500);
  });
}

/** Whether the desktop has crossed its font-ready reveal gate. */
export function desktopFontsLoaded(): boolean {
  return document.getElementById("content")?.classList.contains("fonts-loaded") ?? false;
}
