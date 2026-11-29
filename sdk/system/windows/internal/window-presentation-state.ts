import type { Window } from "../../../gui/toolkit.ts";
import { noteWindowDeparture } from "./window-departures.ts";

type Teardown = () => void | Promise<void>;
interface PresentationState {
  dismiss?: () => void;
  pendingDismiss?: boolean;
  closing?: Promise<void>;
  modal?: Teardown;
  sheet?: Teardown;
}
const states = new WeakMap<Window, PresentationState>();
function state(win: Window): PresentationState {
  let value = states.get(win);
  if (!value) states.set(win, (value = {}));
  return value;
}
export function setDialogDismiss(win: Window, dismiss: () => void): void {
  const value = state(win);
  value.dismiss = dismiss;
  if (value.pendingDismiss) {
    value.pendingDismiss = false;
    dismiss();
  }
}
export function dismissDialog(win: Window): void {
  const value = state(win);
  if (value.dismiss) value.dismiss();
  else value.pendingDismiss = true;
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
