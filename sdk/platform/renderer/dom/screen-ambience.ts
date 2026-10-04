// Renderer-owned full-screen ambience overlay (Cyber FX scanlines + sweep).
//
// Body-level, OUTSIDE #yore-screen on purpose: under html-in-canvas hosts
// the screen host paints #vignette into its canvas, so an animated child
// there would repaint the whole screen host every frame (the idle loop PR
// #978 removed). This element sits above the screen host (z 0) and the
// browser composites its CSS animation itself. Never captured by window,
// cube, or saver snapshots. Visuals live in sdk/platform/renderer/dom/styles/yore-ambience.css.

export interface ScreenAmbience {
  readonly scanlines: boolean;
  readonly sweep: boolean;
}

let overlay: HTMLDivElement | null = null;

export function setScreenAmbience(a: ScreenAmbience): void {
  if (!a.scanlines && !a.sweep) {
    overlay?.remove();
    overlay = null;
    return;
  }
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "yore-ambience";
    overlay.setAttribute("aria-hidden", "true");
    document.body.append(overlay);
  }
  overlay.toggleAttribute("data-scanlines", a.scanlines);
  overlay.toggleAttribute("data-sweep", a.sweep);
}
