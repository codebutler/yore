// Internal bridge between the semantic application Window and the native
// window-manager handle. Apps receive the semantic object; only system policy
// code needs this mapping to reach the DOM-backed frame machinery.

import type { Window } from "../../sdk/gui/toolkit.ts";
import { WindowHandle, type WindowHandle as WindowHandleType } from "../../sdk/platform/window.ts";

const handles = new WeakMap<object, WindowHandleType>();
const windows = new WeakMap<WindowHandleType, Window>();

export function registerSemanticWindow(semanticWindow: Window, handle: WindowHandleType): void {
  handles.set(semanticWindow, handle);
  windows.set(handle, semanticWindow);
}

export function semanticWindowHandle(semanticWindow: Window): WindowHandleType | null {
  return handles.get(semanticWindow) ?? null;
}

export function semanticWindowForHandle(handle: WindowHandleType): Window | null {
  return windows.get(handle) ?? null;
}

/** Resolve a window identity for internal policy state, never for apps. */
export function nativeWindowHandle(semanticWindow: Window | WindowHandleType): WindowHandleType {
  if (semanticWindow instanceof WindowHandle) return semanticWindow;
  const handle = semanticWindowHandle(semanticWindow);
  if (!handle) throw new Error("window is not mounted");
  return handle;
}
