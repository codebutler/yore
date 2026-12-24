// When a question has been in front of the user long enough to be read. What
// something else than the user opened may appear under a click or a key that was
// meant for the window below it, so its agreeing buttons wait for this.

import type { Window } from "../../../gui/toolkit.ts";
import { isOnScreen, onScreenChange } from "../../../platform/lifecycle.ts";
import { screenLockHost } from "../../../platform/screen-lock.ts";
import { after, type Timer } from "../../../std/timers.ts";
import { isPageHidden, onVisibilityChange } from "../../host-lifecycle.ts";

/** How long a question has to be in front before it can be agreed to. */
export const READ_MS = 1000;

/**
 * Calls `changed(true)` once `win` has been on the screen and in front for
 * READ_MS (a locked screen shows none, nor one that is off or has no picture
 * yet), and `changed(false)` as soon as it no longer is; it starts over each time
 * it comes back. Ends with the window. `floats`: it stays above the other windows
 * without being the active one.
 */
export function whenReadable(
  win: Window,
  { floats }: { floats: boolean },
  changed: (readable: boolean) => void,
): void {
  let timer: Timer | null = null;
  const lock = screenLockHost();
  const look = () => {
    const front =
      !win.isSuspended() &&
      (floats || win.isActive()) &&
      !isPageHidden() &&
      isOnScreen() &&
      !lock?.locked?.();
    if (front === (timer !== null)) return;
    timer?.cancel();
    timer = null;
    if (front)
      timer = after(READ_MS, () => {
        changed(true);
      });
    else changed(false);
  };
  win.onSuspendedChange(look).onActiveChange(look);
  win.own(onVisibilityChange(look));
  win.own(onScreenChange(look));
  const unfollow = lock?.onLockedChange?.(look);
  if (unfollow) win.own(unfollow);
  win.own(() => timer?.cancel());
  look();
}
