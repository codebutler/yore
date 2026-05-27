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

if (detect()) document.documentElement.classList.add("mobile");

export function isMobile() {
  return document.documentElement.classList.contains("mobile");
}
