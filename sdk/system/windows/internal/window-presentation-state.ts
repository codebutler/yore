import type { Window } from "../../../gui/toolkit.ts";
import { noteWindowDeparture } from "./window-departures.ts";

type Teardown = () => void | Promise<void>;
interface PresentationState {
  closing?: Promise<void>;
  modal?: Teardown;
  sheet?: Teardown;
}
const states = new WeakMap<Window, PresentationState>();

/** The one sheet of each window: a new one takes its place. */
export const sheetSlots = new WeakMap<Window, Window>();

/** Where a sheet goes that must not take another's place: the sheet that is
 *  open on `win`, or on that one, or else `win`. */
export function topSheet(win: Window): Window {
  let top = win;
  for (;;) {
    const sheet = sheetSlots.get(top);
    if (sheet?.lifecycle !== "mounted" || sheet.isClosed()) return top;
    top = sheet;
  }
}
function state(win: Window): PresentationState {
  let value = states.get(win);
  if (!value) states.set(win, (value = {}));
  return value;
}
export function setPresentationTeardown(
  win: Window,
  kind: "modal" | "sheet",
  teardown: Teardown,
): void {
  state(win)[kind] = teardown;
}
export function restorePresentationTeardown(
  win: Window,
  kind: "modal" | "sheet",
  teardown: Teardown,
): boolean {
  const value = state(win);
  if (value[kind]) return false;
  value[kind] = teardown;
  return true;
}
export function takePresentationTeardown(
  win: Window,
  kind: "modal" | "sheet",
): Teardown | undefined {
  const value = states.get(win);
  const teardown = value?.[kind];
  if (value) Reflect.deleteProperty(value, kind);
  return teardown;
}
export function closeWindowPresentation(win: Window): Promise<void> {
  const value = state(win);
  if (value.closing) return value.closing;
  const teardown = takePresentationTeardown(win, "sheet") ?? takePresentationTeardown(win, "modal");
  if (!teardown) return Promise.resolve();
  const closing = Promise.resolve()
    .then(teardown)
    .finally(() => {
      if (value.closing === closing) delete value.closing;
    });
  value.closing = closing;
  noteWindowDeparture(win, closing);
  return closing;
}

export function hasWindowPresentation(win: Window): boolean {
  const value = states.get(win);
  return !!(value?.modal || value?.sheet || value?.closing);
}
