// Internal bridge between the semantic application Window and the native
// window-manager handle. Apps receive the semantic object; only system policy
// code needs this mapping to reach the DOM-backed frame machinery.

import { windowAnimationState } from "./window-state.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WindowFrameProjectionState } from "../../../platform/renderer/window-frame-contract.ts";
import {
  WindowHandle,
  type WindowHandle as WindowHandleType,
} from "../../../platform/renderer/dom/window.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

const handles = new WeakMap<object, WindowHandleType>();
const windows = new WeakMap<WindowHandleType, Window>();

export function registerSemanticWindow(semanticWindow: Window, handle: WindowHandleType): void {
  handles.set(semanticWindow, handle);
  windows.set(handle, semanticWindow);
  handle.bindTransientState(() => windowAnimationState(semanticWindow));
}

export function semanticWindowHandle(semanticWindow: Window): WindowHandleType | null {
  return handles.get(semanticWindow) ?? null;
}

export function semanticWindowForHandle(handle: WindowHandleType): Window | null {
  return windows.get(handle) ?? null;
}

/** Resolve a browser/guest frame at the presentation boundary before policy dispatch. */
export function requireSemanticWindow(handle: WindowHandleType): Window {
  const win = semanticWindowForHandle(handle);
  if (!win) throw new Error("window has no semantic identity");
  return win;
}

/** Read accepted semantic frame state for desktop policy. */
export function frameStateFor(handle: WindowHandleType): Readonly<WindowFrameProjectionState> {
  const semantic = requireSemanticWindow(handle);
  return windowSystem(semantic).frameState();
}

/** Apply accepted desktop policy state without reading native frame markers. */
export function applyFrameStateFor(
  handle: WindowHandleType,
  patch: Partial<WindowFrameProjectionState>,
): ReturnType<Window["applyFrameState"]> {
  const semantic = requireSemanticWindow(handle);
  return windowSystem(semantic).applyFrameState(patch);
}

/** Capture the exact accepted revision without issuing a renderer projection. */
export function captureFrameStateFor(
  handle: WindowHandleType,
): ReturnType<Window["captureFrameTransition"]> {
  const semantic = requireSemanticWindow(handle);
  return windowSystem(semantic).captureFrameTransition();
}

/** Resolve a window identity for internal policy state, never for apps. */
export function nativeWindowHandle(semanticWindow: Window | WindowHandleType): WindowHandleType {
  if (semanticWindow instanceof WindowHandle) return semanticWindow;
  const handle = semanticWindowHandle(semanticWindow);
  if (!handle) throw new Error("window is not mounted");
  return handle;
}
