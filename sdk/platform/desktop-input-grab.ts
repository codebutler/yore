// A mode over the whole desktop takes the pointer before anything under it.
//
// The desktop input router asks the grab about each sample, before it looks
// for a window: an open menu does not close, a dialog is not in the way, and
// the app under the pointer never learns of the press. Keys go the same way
// through a keyboard handler of the `first` tier (keyboard.ts).

import type { DesktopPointerSample, DesktopWheelSample } from "./desktop-input-routing.ts";

export interface DesktopInputGrab {
  /** "take": the sample ends here. "own": it lands on the mode's own controls,
   *  so it is delivered, to them alone. */
  pointer(sample: DesktopPointerSample): "take" | "own";
  wheel(sample: DesktopWheelSample): "take" | "own";
}

let current: DesktopInputGrab | null = null;

/** Takes the desktop's pointer until the returned function is called. One
 *  mode at a time. */
export function grabDesktopInput(grab: DesktopInputGrab): () => void {
  if (current) throw new Error("Desktop input is already taken");
  current = grab;
  return () => {
    if (current === grab) current = null;
  };
}

/** The mode that has the pointer now, or null. */
export function desktopInputGrab(): DesktopInputGrab | null {
  return current;
}
