import { readLocalStorage } from "./storage.ts";
import { markMobileDocument } from "./renderer/dom/document-state.ts";
// Browser realization of the shell's mobile-mode policy.

let zoomGuardsInstalled = false;

/** Largest short screen edge (CSS px) still treated as a phone. The biggest
 *  phones are ~440; the smallest tablet (iPad mini) is 744. */
export const PHONE_MAX_SHORT_EDGE = 600;

/** Mobile mode is for PHONES: a touch device whose physical screen is too
 *  small for the desktop. A tablet (iPad) is touch but has room for windows,
 *  so it stays on the desktop shell. This reads the device SCREEN, never the
 *  viewport — a narrow desktop window is still a desktop. */
export function isPhoneClass(coarsePointer: boolean, screenShortEdge: number): boolean {
  if (!coarsePointer) return false;
  // An unreadable screen size keeps the old touch-means-mobile answer.
  if (!(screenShortEdge > 0)) return true;
  return screenShortEdge <= PHONE_MAX_SHORT_EDGE;
}

/** Touch CAPABILITY (finger input, no right-click) — phones AND tablets.
 *  Distinct from mobile mode, which is the phone LAYOUT. */
export function coarsePointer(): boolean {
  if (typeof window === "undefined") return false;
  // any-pointer, not pointer: an iPad with a trackpad attached reports a FINE
  // primary pointer while the screen still takes fingers.
  return primaryCoarsePointer() || (window.matchMedia?.("(any-pointer: coarse)").matches ?? false);
}

/** The PRIMARY pointer is a finger — what decides the phone layout. */
function primaryCoarsePointer(): boolean {
  return window.matchMedia?.("(pointer: coarse)").matches ?? false;
}

function detectMobileMode(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const override = new URLSearchParams(window.location.search).get("mobile");
  if (override === "1") return true;
  if (override === "0") return false;
  try {
    if (readLocalStorage("mobileMode") === "1") return true;
  } catch {
    // Storage may be unavailable; pointer capability remains authoritative.
  }
  return isPhoneClass(
    primaryCoarsePointer(),
    Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0),
  );
}

function installZoomGuards(): void {
  if (zoomGuardsInstalled) return;
  zoomGuardsInstalled = true;
  const stop = (event: Event): void => event.preventDefault();
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(type, stop, { passive: false });
  }
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) event.preventDefault();
    },
    { passive: false },
  );
}

/** Detect mobile mode once, stamp the shell state, and install iOS zoom guards. */
export function initializeMobileShell(): boolean {
  const mobile = detectMobileMode();
  if (typeof document === "undefined") return mobile;
  // Page pinch-zoom breaks the desktop on ANY touch screen, tablets included.
  if (mobile || coarsePointer()) installZoomGuards();
  if (mobile) markMobileDocument();
  return mobile;
}
