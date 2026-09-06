// Browser realization of the shell's mobile-mode policy.

let zoomGuardsInstalled = false;

function detectMobileMode(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const override = new URLSearchParams(window.location.search).get("mobile");
  if (override === "1") return true;
  if (override === "0") return false;
  try {
    if (localStorage.getItem("mobileMode") === "1") return true;
  } catch {
    // Storage may be unavailable; pointer capability remains authoritative.
  }
  return window.matchMedia?.("(pointer: coarse)").matches ?? false;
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
  if (!mobile || typeof document === "undefined") return mobile;
  document.documentElement.classList.add("mobile");
  installZoomGuards();
  return true;
}
