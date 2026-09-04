// Per-window application records live here instead of on renderer-owned DOM
// nodes. WindowHandle is interned, so this registry preserves the same
// identity semantics as the old expando while keeping the record typed at
// every call site.

import type { WindowHandle } from "../../sdk/platform/window.ts";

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
  handle: WindowHandle,
  key: WindowInstanceKey<T>,
): T | undefined {
  return instances.get(handle)?.get(key as unknown as WindowInstanceKey<object>) as T | undefined;
}

export function setWindowInstance<T extends object>(
  handle: WindowHandle,
  key: WindowInstanceKey<T>,
  value: T,
): void {
  let values = instances.get(handle);
  if (!values) {
    values = new Map();
    instances.set(handle, values);
  }
  values.set(key as unknown as WindowInstanceKey<object>, value);
}

export function deleteWindowInstance<T extends object>(
  handle: WindowHandle,
  key: WindowInstanceKey<T>,
): void {
  const values = instances.get(handle);
  if (!values) return;
  values.delete(key as unknown as WindowInstanceKey<object>);
  if (values.size === 0) instances.delete(handle);
}
