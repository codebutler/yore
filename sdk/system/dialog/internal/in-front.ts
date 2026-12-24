// When a question has been in front of the user long enough to be read. What
// something else than the user opened may appear under a click or a key that was
// meant for the window below it, so its agreeing buttons wait for this.

import type { Window } from "../../../gui/toolkit.ts";
import { after, type Timer } from "../../../std/timers.ts";
import { isPageHidden, onVisibilityChange } from "../../host-lifecycle.ts";

/** The open questions of no window's, the newest last: it lies over the others. */
const floating: Window[] = [];
/** What looks again when one of them comes or goes. */
const looks = new Set<() => void>();

/** How long a question has to be in front before it can be agreed to. */
export const READ_MS = 1000;

/**
 * Calls `changed(true)` once `win` has been on the screen and in front for
 * READ_MS, and `changed(false)` as soon as it no longer is; it starts over each
 * time it comes back. Ends with the window. `floats`: it stays above every
 * window without being the active one. Only the newest of those counts as in
 * front, and no sheet does while one is there, which may cover it. A screen
 * modal (`isModal`) lies over them all.
 */
export function whenReadable(
  win: Window,
  { floats, isModal }: { floats: boolean; isModal: () => boolean },
  changed: (readable: boolean) => void,
): void {
  let timer: Timer | null = null;
  const look = () => {
    const top = floating.filter((each) => !each.isSuspended()).at(-1);
    const front =
      !win.isSuspended() &&
      !isPageHidden() &&
      (floats ? top === win : win.isActive() && (!top || isModal()));
    if (front === (timer !== null)) return;
    timer?.cancel();
    timer = null;
    if (front)
      timer = after(READ_MS, () => {
        changed(true);
      });
    else changed(false);
  };
  const lookAll = () => {
    for (const each of looks) each();
  };
  looks.add(look);
  if (floats) floating.push(win);
  win.own(() => {
    looks.delete(look);
    if (!floats) return;
    floating.splice(floating.indexOf(win), 1);
    lookAll();
  });
  win.onSuspendedChange(floats ? lookAll : look).onActiveChange(look);
  win.own(onVisibilityChange(look));
  win.own(() => timer?.cancel());
  look();
}
