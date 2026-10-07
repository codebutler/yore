// Browser host glue between the semantic application Window and the DOM
// renderer's frame handle. Window policy never reads this: every policy value
// lives on the semantic Window (window-state.ts, window-policy-state.ts and
// accepted frame state). What remains here is the browser host's own wiring:
// the handle <-> Window map, the frame-lifetime observers that keep the
// registry honest when the DOM removes a frame, and the bridges the DOM
// renderer calls back into. The browser root installs it (browserWindowRoot);
// the native host never loads it.

import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import {
  WindowHandle,
  type WindowHandle as WindowHandleType,
} from "../../../platform/renderer/dom/window.ts";
import {
  registerDesktopPointerBridge,
  registerWindowFrameDetachBridge,
  registerWindowFrameOwnerBridge,
} from "../../../platform/renderer/dom/window-frame-renderer.ts";
import { setDialogWorkingAreaProvider } from "../../../platform/renderer/dom/dialog-host.ts";
import { desktopWindowSystem } from "./desktop-window-binding.ts";
import type { DesktopWindowRegistration, DesktopWindowSystem } from "./desktop-window-system.ts";
import { workingArea } from "./index.ts";
import { clearWindowPolicyState } from "./window-policy-state.ts";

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

/** Resolve a browser/guest frame at the presentation boundary before policy dispatch. */
export function requireSemanticWindow(handle: WindowHandleType): Window {
  const win = semanticWindowForHandle(handle);
  if (!win) throw new Error("window has no semantic identity");
  return win;
}

/** Resolve a window identity for browser presentation code, never for policy. */
export function nativeWindowHandle(semanticWindow: Window | WindowHandleType): WindowHandleType {
  if (semanticWindow instanceof WindowHandle) return semanticWindow;
  const handle = semanticWindowHandle(semanticWindow);
  if (!handle) throw new Error("window is not mounted");
  return handle;
}

const flagDisposers = new WeakMap<WindowHandleType, () => void>();
const registrations = new WeakMap<WindowHandleType, DesktopWindowRegistration>();

/** Register a browser frame's semantic Window and observe the DOM frame for
 *  the two things only it can report: marker changes the window list shows,
 *  and removal by something other than the window system. */
export function registerWindow(
  frame: WindowHandleType,
  system: DesktopWindowSystem = desktopWindowSystem(),
): DesktopWindowRegistration {
  const existing = registrations.get(frame);
  if (existing?.current()) return existing;
  const semanticWindow = semanticWindowForHandle(frame);
  if (!semanticWindow) throw new Error("Window handle has no semantic Window");
  const registration = system.register(semanticWindow);
  registrations.set(frame, registration);
  // Titles, icons and task labels the DOM frame realizes still feed the
  // window list through this observer.
  flagDisposers.set(
    frame,
    frame.onFlagsChange(() => registration.changed()),
  );
  return registration;
}

export function unregisterWindow(frame: WindowHandleType): void {
  const registration = registrations.get(frame);
  if (registration) unregisterRegistration(frame, registration);
}

function unregisterRegistration(
  frame: WindowHandleType,
  registration: DesktopWindowRegistration,
): void {
  if (!registration.current()) return;
  flagDisposers.get(frame)?.();
  flagDisposers.delete(frame);
  if (registrations.get(frame) === registration) registrations.delete(frame);
  clearWindowPolicyState(registration.window);
  registration.unregister();
}

/** Bind a mounted browser frame to its semantic Window's registration. */
export function bindWindowFrame(
  semanticWindow: Window,
  frame: WindowHandleType,
  system: DesktopWindowSystem = desktopWindowSystem(),
): void {
  const registration = registerWindow(frame, system);
  frame.onDisconnect(() => unregisterRegistration(frame, registration));
  // DOM-side listeners (dialog sheets, engine canvases, the Wayland
  // compositor) hear a settled frame through the handle.
  windowSystem(semanticWindow).onFrameEvent((event) => {
    if (event.type === "geometry-settled") frame.emitGeomSettled();
  });
}

let bridgesInstalled = false;

/** Install the window system's answers to the DOM renderer's callbacks. */
export function installBrowserFrameBridges(): void {
  if (bridgesInstalled) return;
  bridgesInstalled = true;
  registerWindowFrameDetachBridge((frame) => {
    // The renderer invokes this bridge immediately BEFORE native removal.
    // Capture semantic identity now, but publish settlement from the
    // handle's real disconnect boundary. app-mount's earlier disconnect owner
    // disposes the MountedWidgetTree first, so subscribers observe a
    // completed lifetime and never need a post-disposal handle lookup.
    const registration = registrations.get(frame);
    if (registration?.current()) {
      const settle = registration.detachedSettlement();
      let stop = () => {};
      stop = frame.onDisconnect(() => {
        stop();
        settle();
      });
    }
    // Pre-removal cleanup is deliberately non-terminal. The exact
    // registration is unregistered by the real disconnect observer after
    // mounted disposal.
    const semanticWindow = semanticWindowForHandle(frame);
    if (semanticWindow) desktopWindowSystem().removeFromActiveStack(semanticWindow);
  });
  registerWindowFrameOwnerBridge((frame, owner) => {
    const semanticWindow = semanticWindowForHandle(frame);
    if (!semanticWindow) return;
    desktopWindowSystem().setOwner(semanticWindow, owner ? semanticWindowForHandle(owner) : null);
  });
  registerDesktopPointerBridge(() => {
    desktopWindowSystem().deactivateDesktop();
  });
  setDialogWorkingAreaProvider(workingArea);
}
