// The windows on their way off the desktop: closed, still drawn while their
// departure runs (a sheet sliding away, a window's close fade), disposed when
// it ends. Whoever tears down the windows of a quitting app waits for a
// departure instead of cutting it off.

import type { Window } from "../../../gui/toolkit.ts";

const departures = new WeakMap<Window, Promise<void>>();

/** `win` is leaving the desktop until `gone` settles. */
export function noteWindowDeparture(win: Window, gone: Promise<unknown>): void {
  const done = gone.then(
    () => {},
    () => {},
  );
  departures.set(win, done);
  void done.then(() => {
    if (departures.get(win) === done) departures.delete(win);
  });
}

/** Settles once `win`'s departure has run; null when it is not leaving. */
export function windowDeparture(win: Window): Promise<void> | null {
  return win.lifecycle === "disposed" ? null : (departures.get(win) ?? null);
}
