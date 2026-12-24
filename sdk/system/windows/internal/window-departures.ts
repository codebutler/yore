// The windows on their way off the desktop: closed, still drawn while their
// departure runs (a sheet sliding away, a window's close fade), disposed when
// it ends. Whoever tears down the windows of a quitting app waits for a
// departure instead of cutting it off.

import type { Window } from "../../../gui/toolkit.ts";

const departures = new WeakMap<Window, Promise<void>>();
type Leaving = (win: Window, over: Promise<void>) => void;
const listeners = new Set<Leaving>();
const settled = (over: Promise<unknown>) =>
  over.then(
    () => {},
    () => {},
  );

/** Hears every window that starts to go, by a close or a hide, and when that
 *  is over: it has gone, or it stays after all. One window's going may come
 *  in parts (its close action, then its fade), each told in time for the
 *  next. */
export function onWindowLeaving(listener: Leaving): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `win` starts to go, until `over` settles. */
export function noteWindowLeaving(win: Window, over: Promise<unknown>): void {
  const done = settled(over);
  for (const listener of [...listeners]) listener(win, done);
}

/** `win` is leaving the desktop until `gone` settles. */
export function noteWindowDeparture(win: Window, gone: Promise<unknown>): void {
  const done = settled(gone);
  departures.set(win, done);
  noteWindowLeaving(win, done);
  void done.then(() => {
    if (departures.get(win) === done) departures.delete(win);
  });
}

/** Settles once `win`'s departure has run; null when it is not leaving. */
export function windowDeparture(win: Window): Promise<void> | null {
  return win.lifecycle === "disposed" ? null : (departures.get(win) ?? null);
}
