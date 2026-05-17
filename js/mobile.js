// Mobile gate. Sets html.mobile on import and exports isMobile() as the
// single source of truth for JS consumers. CSS rules nest under
// `html.mobile …`. JS callers check isMobile() directly. Evaluated once
// at load — mode does not flip live.
//
// Triggers (any one fires the gate):
//   1. ?mobile=1 query param (manual override, e.g. for testing on a
//      desktop browser without touch emulation).
//   2. localStorage.mobileMode === '1' (sticky toggle for the same).
//   3. (pointer: coarse) — touch devices.
//   4. (max-width: 800px) — narrow viewports as a fallback for desktop
//      browsers that resize to phone widths without enabling touch.

function detect() {
  if (typeof matchMedia !== 'function') return false;
  try {
    const p = new URLSearchParams(location.search);
    if (p.get('mobile') === '1') return true;
    if (p.get('mobile') === '0') return false;
  } catch {}
  try {
    if (localStorage.getItem('mobileMode') === '1') return true;
  } catch {}
  if (matchMedia('(pointer: coarse)').matches) return true;
  if (matchMedia('(max-width: 800px)').matches) return true;
  return false;
}

if (detect()) document.documentElement.classList.add('mobile');

export function isMobile() {
  return document.documentElement.classList.contains('mobile');
}
