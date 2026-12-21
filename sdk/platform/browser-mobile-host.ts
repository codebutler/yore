// Browser realization of phone layout and touch capability.
import { isPhoneClass, type MobileHost } from "./mobile.ts";
import { readLocalStorage } from "./storage.ts";
import { markMobileDocument } from "./renderer/dom/document-state.ts";
import { isBrowserCoarsePointer, targetOwnsTouch } from "./renderer/dom/browser-ui-services.ts";

export { isBrowserCoarsePointer, targetOwnsTouch };

let initialized: boolean | null = null;
let zoomGuardsInstalled = false;

// The primary pointer decides phone layout. Any coarse pointer also enables
// touch affordances when a tablet has a trackpad attached.
function primaryCoarsePointer(view: Partial<Window> = window): boolean {
  return view.matchMedia?.("(pointer: coarse)").matches ?? false;
}

function coarsePointer(): boolean {
  if (typeof window === "undefined") return false;
  return isBrowserCoarsePointer(window);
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
  // Use the physical screen, never the viewport: resizing a desktop browser
  // window must not turn it into a phone.
  const browser: Partial<Window> = window;
  return isPhoneClass(
    primaryCoarsePointer(browser),
    Math.min(browser.screen?.width ?? 0, browser.screen?.height ?? 0),
  );
}

function installZoomGuards(): void {
  if (zoomGuardsInstalled) return;
  zoomGuardsInstalled = true;
  const stop = (event: Event): void => {
    event.preventDefault();
  };
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(type, stop, { passive: false });
  }
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1 && !targetOwnsTouch(event)) event.preventDefault();
    },
    { passive: false },
  );
}

export const browserMobileHost: MobileHost = {
  initializeShell(): boolean {
    if (initialized !== null) return initialized;
    const mobile = detectMobileMode();
    if (typeof document !== "undefined") {
      // Page pinch zoom breaks the desktop on all touch screens, including
      // tablets that retain the desktop layout.
      if (mobile || coarsePointer()) installZoomGuards();
      if (mobile) markMobileDocument();
    }
    initialized = mobile;
    return mobile;
  },
  coarsePointer,
};
