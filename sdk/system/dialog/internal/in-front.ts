// When a question has been in front of the user long enough to be read. What
// something else than the user opened may appear under a click or a key that was
// meant for the window below it, so its agreeing buttons wait for this.

import type { Window } from "../../../gui/toolkit.ts";
import { isOnScreen, onScreenChange } from "../../../platform/lifecycle.ts";
import { screenLockHost } from "../../../platform/screen-lock.ts";
import { after, type Timer } from "../../../std/timers.ts";
import { on } from "../../bus.ts";
import { isPageHidden, onVisibilityChange } from "../../host-lifecycle.ts";
import {
  desktopWindowSystem,
  hasDesktopWindowSystem,
} from "../../windows/internal/desktop-window-binding.ts";
import { TOPIC_WINDOWS_CHANGED } from "../../windows/internal/window-system-events.ts";

/** How long a question has to be in front before it can be agreed to. */
export const READ_MS = 1000;

interface Question {
  readonly win: Window;
  readonly floats: boolean;
  look(): void;
}

/** The open questions, the oldest first. */
const open: Question[] = [];
/** The one that lies over the others, and the only one that can be agreed to. */
let front: Question | null = null;

/** Whether the user can press it now: no screen modal and no sheet holds the
 *  input, and a sheet's window is the active one. */
function isWithinReach({ win, floats }: Question): boolean {
  return (
    !win.isSuspended() &&
    (floats || win.isActive()) &&
    (!hasDesktopWindowSystem() || desktopWindowSystem().inputWindow(win) === win)
  );
}

/** The one in front stays there while it is within reach: one that opens later,
 *  whoever makes it, neither covers it nor starts its wait again. */
function settle(): void {
  const next = front && isWithinReach(front) ? front : (open.find(isWithinReach) ?? null);
  if (next !== front) {
    front = next;
    if (hasDesktopWindowSystem()) desktopWindowSystem().frontQuestion(next?.win ?? null);
  }
  for (const each of open) each.look();
}

/**
 * Calls `changed(true)` once `win` has been on the screen and in front for
 * READ_MS (a locked screen shows none, nor one that is off or has no picture
 * yet), and `changed(false)` as soon as it no longer is; it starts over each time
 * it comes back. Ends with the window. `floats`: it belongs to no window, and is
 * in front without being the active one.
 */
export function whenReadable(
  win: Window,
  { floats }: { floats: boolean },
  changed: (readable: boolean) => void,
): void {
  let timer: Timer | null = null;
  const lock = screenLockHost();
  const question: Question = {
    win,
    floats,
    look() {
      const shown = front === question && !isPageHidden() && isOnScreen() && !lock?.locked?.();
      if (shown === (timer !== null)) return;
      timer?.cancel();
      timer = null;
      if (shown)
        timer = after(READ_MS, () => {
          changed(true);
        });
      else changed(false);
    },
  };
  open.push(question);
  win.onSuspendedChange(settle).onActiveChange(settle);
  win.own(
    onVisibilityChange(() => {
      question.look();
    }),
  );
  win.own(
    onScreenChange(() => {
      question.look();
    }),
  );
  const unfollow = lock?.onLockedChange?.(() => {
    question.look();
  });
  if (unfollow) win.own(unfollow);
  // A screen modal came or went. A handler of its own: the bus keeps each
  // function once, so the first question to close would take a shared one along.
  win.own(
    on(TOPIC_WINDOWS_CHANGED, () => {
      settle();
    }),
  );
  win.own(() => {
    timer?.cancel();
    open.splice(open.indexOf(question), 1);
    if (front === question) front = null;
    settle();
  });
  settle();
}
