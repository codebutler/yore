// Whether a press opens the item it lands on (a desktop icon, a file tile).
//
// A mouse or pen opens on a double-click. A touch opens on a tap, as a
// touch screen does, because there is no hover to tell selecting from
// opening. Two touch presses on one item continue one click sequence (the
// renderers count a double-tap the way a browser does), so the second tap of
// a double-tap arrives with `clickCount` 2: it belongs to the tap that
// already opened, and must not open again. One rule, shared by every widget
// that opens on activation, so they cannot disagree.

/** What `pressOpens` reads of a press. */
export interface OpeningPress {
  readonly clickCount: number;
  readonly pointerType?: "mouse" | "touch" | "pen" | "unknown";
}

/** True when this press opens the item: a touch's first tap, or a second
 *  (or later) click of anything else. */
export function pressOpens(press: OpeningPress): boolean {
  return press.pointerType === "touch" ? press.clickCount === 1 : press.clickCount > 1;
}
