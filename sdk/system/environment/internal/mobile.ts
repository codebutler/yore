// Mobile gate. Sets html.mobile on import and exports isMobile() as the
// single source of truth for JS consumers. CSS rules nest under
// `html.mobile …`. JS callers check isMobile() directly. Evaluated once
// at load — mode does not flip live.
//
// Triggers (any one fires the gate):
//   1. ?mobile=1 query param (manual override, e.g. for testing on a
//      desktop browser without touch emulation).
//   2. localStorage.mobileMode === '1' (sticky toggle for the same).
//   3. (pointer: coarse) on a phone-sized SCREEN. Tablets (iPad) are touch
//      but keep the desktop shell. Viewport width is intentionally not
//      consulted: a narrow desktop window is still a desktop.

import { coarsePointer, initializeMobileShell } from "../../../platform/mobile.ts";

const mobile = initializeMobileShell();

export function isMobile() {
  return mobile;
}

/** Touch input capability — true on phones AND tablets. Gate finger-input
 *  affordances (long-press context menus) on this, never on isMobile(),
 *  which is the phone LAYOUT and is off on an iPad. */
export function isTouch() {
  return mobile || coarsePointer();
}
