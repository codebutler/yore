// Per-window application records live on the semantic identity instead of a
// renderer-owned peer, keeping independent hosts and mounted generations
// isolated without native lookup.

import type { Window } from "../../sdk/gui/toolkit.ts";

declare const instanceType: unique symbol;

/** A typed slot shared by the app modules that own one kind of window. */
export interface WindowInstanceKey<T extends object> {
  readonly name: string;
  readonly [instanceType]: (value: T) => T;
}

const instances = new WeakMap<Window, Map<WindowInstanceKey<object>, object>>();

export function createWindowInstanceKey<T extends object>(name: string): WindowInstanceKey<T> {
  return Object.freeze({ name }) as unknown as WindowInstanceKey<T>;
}

export function getWindowInstance<T extends object>(
  appWindow: Window,
  key: WindowInstanceKey<T>,
): T | undefined {
  return instances.get(appWindow)?.get(key as unknown as WindowInstanceKey<object>) as
    | T
    | undefined;
}

export function setWindowInstance<T extends object>(
  appWindow: Window,
  key: WindowInstanceKey<T>,
  value: T,
): void {
  let values = instances.get(appWindow);
  if (!values) {
    values = new Map();
    instances.set(appWindow, values);
  }
  values.set(key as unknown as WindowInstanceKey<object>, value);
}

/** Drop every app record on a window — the dev-loop hot rebuild does this so
 *  the new module's "first mount only" initialisation runs again. */
export function clearWindowInstances(appWindow: Window): void {
  instances.delete(appWindow);
}

export function deleteWindowInstance<T extends object>(
  appWindow: Window,
  key: WindowInstanceKey<T>,
): void {
  const values = instances.get(appWindow);
  if (!values) return;
  values.delete(key as unknown as WindowInstanceKey<object>);
  if (values.size === 0) instances.delete(appWindow);
}
