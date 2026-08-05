// Mobile gate. Sets html.mobile on import and exports isMobile() as the
// single source of truth for JS consumers. CSS rules nest under
// `html.mobile …`. JS callers check isMobile() directly. Evaluated once
// at load — mode does not flip live.
//
// Triggers (any one fires the gate):
//   1. ?mobile=1 query param (manual override, e.g. for testing on a
//      desktop browser without touch emulation).
//   2. localStorage.mobileMode === '1' (sticky toggle for the same).
//   3. (pointer: coarse) — touch devices. Viewport width is intentionally
//      not consulted: a narrow desktop window is still a desktop.

function detect() {
  if (typeof matchMedia !== "function") return false;
  try {
    const p = new URLSearchParams(location.search);
    if (p.get("mobile") === "1") return true;
    if (p.get("mobile") === "0") return false;
  } catch {}
  try {
    if (localStorage.getItem("mobileMode") === "1") return true;
  } catch {}
  return matchMedia("(pointer: coarse)").matches;
}

// iOS Safari ignores the viewport meta's user-scalable=no, so pinch-zoom has
// to be cancelled at the event level. (Double-tap zoom is handled by
// `touch-action: manipulation` on html/body in js/base-sheet.ts; don't
// preventDefault touchend for it — that also swallows the synthesized click.)
function installZoomGuards() {
  const stop = (e: Event) => e.preventDefault();
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(type, stop, { passive: false });
  }
  document.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );
}

if (detect()) {
  document.documentElement.classList.add("mobile");
  installZoomGuards();
}

export function isMobile() {
  return document.documentElement.classList.contains("mobile");
}
