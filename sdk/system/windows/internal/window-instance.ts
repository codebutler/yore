// Per-window application records live here instead of on renderer-owned DOM
// nodes. WindowHandle is interned, so this registry preserves the same
// identity semantics as the old expando while keeping the record typed at
// every call site.

import type { WindowHandle } from "../../sdk/platform/window.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { nativeWindowHandle } from "./semantic-window.ts";

declare const instanceType: unique symbol;

/** A typed slot shared by the app modules that own one kind of window. */
export interface WindowInstanceKey<T extends object> {
  readonly name: string;
  readonly [instanceType]: (value: T) => T;
}

const instances = new WeakMap<WindowHandle, Map<WindowInstanceKey<object>, object>>();

export function createWindowInstanceKey<T extends object>(name: string): WindowInstanceKey<T> {
  return Object.freeze({ name }) as unknown as WindowInstanceKey<T>;
}

export function getWindowInstance<T extends object>(
  handle: WindowHandle | Window,
  key: WindowInstanceKey<T>,
): T | undefined {
  return instances
    .get(nativeWindowHandle(handle))
    ?.get(key as unknown as WindowInstanceKey<object>) as T | undefined;
}

export function setWindowInstance<T extends object>(
  handle: WindowHandle | Window,
  key: WindowInstanceKey<T>,
  value: T,
): void {
  const native = nativeWindowHandle(handle);
  let values = instances.get(native);
  if (!values) {
    values = new Map();
    instances.set(native, values);
  }
  values.set(key as unknown as WindowInstanceKey<object>, value);
}

/** Drop every app record on a window — the dev-loop hot rebuild does this so
 *  the new module's "first mount only" initialisation runs again. */
export function clearWindowInstances(handle: WindowHandle | Window): void {
  instances.delete(nativeWindowHandle(handle));
}

export function deleteWindowInstance<T extends object>(
  handle: WindowHandle | Window,
  key: WindowInstanceKey<T>,
): void {
  const native = nativeWindowHandle(handle);
  const values = instances.get(native);
  if (!values) return;
  values.delete(key as unknown as WindowInstanceKey<object>);
  if (values.size === 0) instances.delete(native);
}
