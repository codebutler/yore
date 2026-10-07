// DOM-free window policy. Native frames are opaque platform capabilities;
// browser realization lives in sdk/platform/renderer.

import { CELL } from "./state.ts";
import { windowAnimationState } from "./window-state.ts";
import { desktopWindowSystem } from "./desktop-window-binding.ts";
import { snapEnabled } from "./window-snap-prefs.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { viewport, onViewportResize } from "../../../platform/viewport.ts";
import { WindowHandle } from "../../../platform/renderer/dom/window.ts";
import {
  nativeWindowHandle,
  semanticWindowForHandle,
  semanticWindowHandle,
} from "./semantic-window.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WindowFrameEvent } from "../../../platform/renderer/window-frame-contract.ts";
import {
  registerDesktopPointerBridge,
  registerWindowFrameOwnerBridge,
  registerWindowFrameDetachBridge,
} from "../../../platform/renderer/dom/window-frame-renderer.ts";
import { setDialogWorkingAreaProvider } from "../../../platform/renderer/dom/dialog-host.ts";
import { installDesktopArea } from "../../../platform/desktop-area.ts";
import {
  windowEffects,
  type WindowWobbleGesture,
} from "../../../platform/renderer/window-effects.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";
import { clearWindowPolicyState } from "./window-policy-state.ts";
import type { DesktopWindowRegistration, DesktopWindowSystem } from "./desktop-window-system.ts";
import { WINDOW_Z } from "./window-system-constants.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
export { TOPIC_WINDOWS_CHANGED, TOPIC_WINDOW_OPENED } from "./window-system-events.ts";

type WindowIdentity = WindowHandle | Window;
function semanticOf(value: WindowIdentity): Window | null {
  return value instanceof WindowHandle ? semanticWindowForHandle(value) : value;
}
export const Z = WINDOW_Z;

let clusterReflow: ((group: string) => void) | null = null;
export function registerReflowCluster(fn: (group: string) => void): void {
  clusterReflow = fn;
}
export function reflowCluster(group: string): void {
  clusterReflow?.(group);
}

export interface Strut {
  readonly edge: string;
  readonly size: number | (() => number);
}
const struts = new Set<Strut>();
export function reserveStrut(value: Strut): () => void {
  const strut = { ...value };
  struts.add(strut);
  onChrome();
  return () => {
    struts.delete(strut);
    onChrome();
  };
}
export interface WorkingArea {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}
export function workingArea(): WorkingArea {
  const size = viewport();
  let top = 0,
    left = 0,
    right = size.width,
    bottom = size.height;
  for (const strut of struts) {
    const px = typeof strut.size === "function" ? strut.size() : strut.size;
    if (strut.edge === "top") top += px;
    if (strut.edge === "bottom") bottom -= px;
    if (strut.edge === "left") left += px;
    if (strut.edge === "right") right -= px;
  }
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}
export const SNAP_REGIONS = [
  "left",
  "right",
  "top",
  "bottom",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;
export function snapRectFor(
  region: string,
  wa = workingArea(),
): { left: number; top: number; width: number; height: number } | null {
  const hw = wa.width / 2,
    hh = wa.height / 2,
    x = wa.left + hw,
    y = wa.top + hh;
  return (
    (
      {
        left: { left: wa.left, top: wa.top, width: hw, height: wa.height },
        right: { left: x, top: wa.top, width: hw, height: wa.height },
        top: { left: wa.left, top: wa.top, width: wa.width, height: hh },
        bottom: { left: wa.left, top: y, width: wa.width, height: hh },
        "top-left": { left: wa.left, top: wa.top, width: hw, height: hh },
        "top-right": { left: x, top: wa.top, width: hw, height: hh },
        "bottom-left": { left: wa.left, top: y, width: hw, height: hh },
        "bottom-right": { left: x, top: y, width: hw, height: hh },
      } as const
    )[region] ?? null
  );
}
function onChrome(): void {
  clampAllWindows();
  reapplyMaximized();
}

const flagDisposers = new WeakMap<WindowHandle, () => void>();
const registrations = new WeakMap<WindowHandle, DesktopWindowRegistration>();
export function registerWindow(
  frame: WindowHandle,
  windowSystem: DesktopWindowSystem = desktopWindowSystem(),
): DesktopWindowRegistration {
  const existing = registrations.get(frame);
  if (existing?.current()) return existing;
  const semanticWindow = semanticWindowForHandle(frame);
  if (!semanticWindow) throw new Error("Window handle has no semantic Window");
  const registration = windowSystem.register(semanticWindow);
  registrations.set(frame, registration);
  flagDisposers.set(
    frame,
    frame.onFlagsChange(() => {
      // Transitional native markers still feed window-list consumers while
      // their deferred policy/presentation debts are migrated. Accepted
      // semantic activation owns input-lead selection independently.
      registration.changed();
    }),
  );
  return registration;
}
export function unregisterWindow(frame: WindowHandle): void {
  const registration = registrations.get(frame);
  if (registration) unregisterRegistration(frame, registration);
}
function unregisterRegistration(
  frame: WindowHandle,
  registration: DesktopWindowRegistration,
): void {
  if (!registration.current()) return;
  flagDisposers.get(frame)?.();
  flagDisposers.delete(frame);
  if (registrations.get(frame) === registration) registrations.delete(frame);
  clearWindowPolicyState(registration.window);
  registration.unregister();
}
export function listWindowHandles(): WindowHandle[] {
  return desktopWindowSystem()
    .windows()
    .map(nativeWindowHandle)
    .filter((frame) => registrations.get(frame)?.current() === true);
}
export function listSemanticWindows(): Window[] {
  // A window removed from the DOM by something other than its handle leaves
  // the registry only once the disconnect observer runs; skip it until then,
  // since its semantic Window is already unmounted and cannot answer.
  return desktopWindowSystem()
    .windows()
    .filter((win) => win.lifecycle === "mounted");
}

/** Exact desktop-policy lifetime for action scheduling and close settlement. */
export function windowRegistration(value: WindowIdentity): DesktopWindowRegistration | null {
  const semanticWindow = semanticOf(value);
  return semanticWindow ? desktopWindowSystem().registration(semanticWindow) : null;
}

let revealHook: ((frame: Window) => boolean | void) | null = null;
export function setWindowRevealHook(fn: (frame: Window) => boolean | void): () => void {
  revealHook = fn;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (revealHook === fn) revealHook = null;
  };
}
export function bringToFront(
  value: WindowIdentity,
  system: DesktopWindowSystem = desktopWindowSystem(),
): ReturnType<Window["applyFrameState"]> | null {
  const semanticWindow = semanticOf(value);
  if (!semanticWindow) return null;
  const registration = system.registration(semanticWindow);
  if (!registration?.current()) return null;
  if (revealHook && frameSystem(semanticWindow).frameState().offDesktop) revealHook(semanticWindow);
  if (!registration.current()) return null;
  return system.bringToFront(semanticWindow);
}
export const activateWindow = bringToFront;
export function focusPrevious(): void {
  desktopWindowSystem().focusPrevious();
}
export function removeFromActiveStack(value: WindowIdentity): void {
  const semanticWindow = semanticOf(value);
  if (semanticWindow) desktopWindowSystem().removeFromActiveStack(semanticWindow);
}
export function activeSemanticWindow(): Window | null {
  return desktopWindowSystem().activeWindow();
}
export function activeWindow(): WindowHandle | null {
  const semanticWindow = desktopWindowSystem().activeWindow();
  return semanticWindow ? nativeWindowHandle(semanticWindow) : null;
}
export function activeWindowHandle(): WindowHandle | null {
  return activeWindow();
}
export function activeWindowGroup(): string | null {
  return desktopWindowSystem().activeGroup();
}
export function frontmostWindow(app: string): WindowHandle | null {
  const semanticWindow = desktopWindowSystem().frontmost(app);
  return semanticWindow ? nativeWindowHandle(semanticWindow) : null;
}
export function notifyWindowDeactivated(value: WindowIdentity): void {
  const semanticWindow = semanticOf(value);
  if (semanticWindow) desktopWindowSystem().notifyDeactivated(semanticWindow);
}
export function clampToViewport(
  value: WindowIdentity,
  left: number,
  top: number,
): { left: number; top: number } {
  const semanticWindow = semanticOf(value);
  if (!semanticWindow) throw new Error("Window has no semantic identity");
  const width = semanticWindow.frame().width || 200,
    wa = workingArea();
  return {
    left: Math.max(wa.left - width + 50, Math.min(wa.right - 50, left)),
    top: Math.max(wa.top, Math.min(wa.bottom - 14, top)),
  };
}
function clampAllWindows(): void {
  const wa = workingArea();
  for (const m of listSemanticWindows()) {
    if (
      frameSystem(m).frameState().minimized ||
      frameSystem(m).frameState().maximized ||
      windowAnimationState(m).snapRegion !== null
    )
      continue;
    const f = m.frame(),
      left = Math.max(wa.left, Math.min(Math.max(wa.left, wa.right - (f.width || 200)), f.left)),
      top = Math.max(wa.top, Math.min(Math.max(wa.top, wa.bottom - (f.height || 100)), f.top));
    if (left !== f.left || top !== f.top) m.setGeometry({ left, top });
  }
}
function reapplyMaximized(): void {
  const wa = workingArea();
  for (const m of listSemanticWindows()) {
    if (frameSystem(m).frameState().minimized) continue;
    const frame = semanticWindowHandle(m);
    if (frameSystem(m).frameState().maximized) {
      m.setGeometry({ left: wa.left, top: wa.top, width: wa.width, height: wa.height });
      if (!isMobile()) frame?.applyHeight(wa.height);
    }
    const snapped = windowAnimationState(m).snapRegion;
    if (snapped) {
      const r = snapRectFor(snapped, wa);
      if (r) {
        m.setGeometry(r);
        if (!isMobile()) frame?.applyHeight(r.height);
      }
    }
  }
}

export function bindWindowFrame(
  semanticWindow: Window,
  frame: WindowHandle,
  windowSystem: DesktopWindowSystem = desktopWindowSystem(),
): void {
  const registration = registerWindow(frame, windowSystem);
  frame.onDisconnect(() => unregisterRegistration(frame, registration));
  frameSystem(semanticWindow).onFrameEvent((event) => {
    if (event.type === "geometry-settled") frame.emitGeomSettled();
  });
}

/** Gesture decoration and constraints are shared by every window host. */
export function bindWindowGestures(semanticWindow: Window): void {
  frameSystem(semanticWindow).setDragClamp((left, top) =>
    clampToViewport(semanticWindow, left, top),
  );
  frameSystem(semanticWindow).setSnapToGrid(snapEnabled);
  let wobble: WindowWobbleGesture | null = null;
  semanticWindow.own(() => {
    wobble?.cancel();
    wobble = null;
  });
  frameSystem(semanticWindow).onFrameEvent((event: WindowFrameEvent) => {
    if (event.type === "drag-start" && fxEnabled("wobbly")) {
      wobble?.cancel();
      wobble = windowEffects().wobble(
        (dragCompanions?.(semanticWindow) ?? [semanticWindow]).map((member) =>
          frameSystem(member).frameId(),
        ),
        event.gesture.pointer,
      );
    }
    if (event.type === "resize-start" && fxEnabled("wobbly")) {
      wobble?.cancel();
      wobble = windowEffects().wobble([frameSystem(semanticWindow).frameId()], null);
    }
    if (event.type === "drag-end" || event.type === "resize-end") {
      const current = wobble;
      wobble = null;
      current?.release();
      // Snapping is a menu command, so a drag or resize the user ends takes
      // the window out of its snap (the frame drops its snapped look the same
      // way). Forget the region and the rect a restore would go back to, or
      // a work-area change re-snaps it and a stored layout keeps the old rect.
      const state = windowAnimationState(semanticWindow);
      if (state.snapRegion !== null && !frameSystem(semanticWindow).frameState().maximized) {
        state.snapRegion = null;
        state.preMaxRect = null;
      }
    }
  });
}
export const snap = (value: number): number => Math.round(value / CELL) * CELL;
export function setWindowGeom(
  title: string,
  opts: { left?: number; top?: number; width?: number; height?: number },
  group: string | null = null,
): void {
  const m = desktopWindowSystem()
    .windows()
    .find((x) => x.name() === title && (group == null || frameSystem(x).group() === group));
  if (!m || frameSystem(m).frameState().maximized) return;
  m.setGeometry(Object.fromEntries(Object.entries(opts).map(([k, v]) => [k, snap(v as number)])));
}
export function getWindowsInGroup(group: string, { includeDetached = false } = {}): WindowHandle[] {
  return group
    ? listWindowHandles().filter(
        (m) => m.group() === group && (includeDetached || !m.flag("detached")),
      )
    : [];
}
export function seedWindowSize(
  title: string,
  opts: { width?: number; height?: number },
  group: string | null = null,
): void {
  const m = desktopWindowSystem()
    .windows()
    .find((x) => x.name() === title && (group == null || frameSystem(x).group() === group));
  if (!m) return;
  const f = frameSystem(m).authoredGeometry();
  if (!f) return;
  m.setGeometry({
    ...(opts.width != null && f.width === null ? { width: snap(opts.width) } : {}),
    ...(opts.height != null && f.height === null ? { height: snap(opts.height) } : {}),
  });
}
type LayoutFn = (ctx: { wa: WorkingArea; snap: typeof snap }) => void;
const layouts = new Set<LayoutFn>();
let laidOut = false;
export function onLayout(fn: LayoutFn): () => void {
  layouts.add(fn);
  if (laidOut) fn({ wa: workingArea(), snap });
  return () => layouts.delete(fn);
}
export function layout(): void {
  laidOut = true;
  for (const fn of layouts) fn({ wa: workingArea(), snap });
}
export function init(): () => void {
  layout();
  const stopResize = onViewportResize(() => {
    onChrome();
    layout();
  });
  const first = listSemanticWindows().find(
    (win) => !frameSystem(win).frameState().minimized && !frameSystem(win).frameState().pinned,
  );
  if (first) desktopWindowSystem().bringToFront(first);
  return stopResize;
}

registerWindowFrameDetachBridge((frame) => {
  // The renderer invokes this bridge immediately BEFORE native removal. Capture
  // semantic identity now, but publish settlement from the handle's real
  // disconnect boundary. app-mount's earlier disconnect owner disposes the
  // MountedWidgetTree first, so subscribers observe a completed lifetime and
  // never need a post-disposal handle lookup.
  const registration = registrations.get(frame);
  if (registration?.current()) {
    const settle = registration.detachedSettlement();
    let stop = () => {};
    stop = frame.onDisconnect(() => {
      stop();
      settle();
    });
  }
  // Pre-removal cleanup is deliberately non-terminal. The exact registration
  // is unregistered by the real disconnect observer after mounted disposal.
  removeFromActiveStack(frame);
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
// Toolkit widgets that open or remember windows (DocumentLayout) place them
// in the work area and store a maximized/snapped window at its normal frame.
installDesktopArea({
  workArea: () => {
    const { left, top, width, height } = workingArea();
    return { left, top, width, height };
  },
  normalFrame: (frameId) => {
    let windows: readonly Window[];
    try {
      windows = desktopWindowSystem().windows();
    } catch {
      return null; // no desktop window system bound (yet)
    }
    const win = windows.find((candidate) => String(frameSystem(candidate).frameId()) === frameId);
    if (!win) return null;
    const state = windowAnimationState(win);
    if (!frameSystem(win).frameState().maximized && state.snapRegion === null) return null;
    const rect = state.preMaxRect;
    if (!rect) return null;
    const { left, top, width, height } = rect;
    return typeof left === "number" &&
      typeof top === "number" &&
      typeof width === "number" &&
      typeof height === "number"
      ? { left, top, width, height }
      : null;
  },
});

let dragCompanions: ((frame: Window) => readonly Window[]) | null = null;
export function registerDragCompanions(fn: (frame: Window) => readonly Window[]): void {
  dragCompanions = fn;
}
