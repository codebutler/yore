/** Persistent, opt-in trace for the browser side of shared rich editing. */
export function richTextDebugEnabled(): boolean {
  try {
    // Console work in Chromium's experimental html-in-canvas keyboard path
    // can replay a focused receiver's keydown instead of delivering text.
    // The opt-in trace must not perturb the mode it is meant to diagnose.
    if (
      typeof CanvasRenderingContext2D !== "undefined" &&
      "drawElementImage" in CanvasRenderingContext2D.prototype
    )
      return false;
    return localStorage.getItem("yore.richText.inputDebug") === "1";
  } catch {
    return false;
  }
}

export function richTextDebug(phase: string, data: Record<string, unknown> = {}): void {
  if (!richTextDebugEnabled()) return;
  console.debug("[rich-text/input]", phase, JSON.stringify({ at: performance.now(), ...data }));
}

export function richTextActiveElement(doc: Document): string {
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (!active) return "none";
  return `${active.tagName.toLowerCase()}${active.getAttribute("aria-label") ? `:${active.getAttribute("aria-label")}` : ""}`;
}
