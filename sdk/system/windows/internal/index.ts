// DOM-free window policy. Native frames are opaque platform capabilities;
// browser realization lives in sdk/platform/renderer.

import { CELL } from "./state.ts";
import { windowAnimationState } from "./window-state.ts";
import { desktopWindowSystem, hasDesktopWindowSystem } from "./desktop-window-binding.ts";
import { snapEnabled } from "./window-snap-prefs.ts";
import { viewportSafeArea } from "../../../platform/viewport.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WindowFrameEvent } from "../../../platform/renderer/window-frame-contract.ts";
import { installDesktopArea, type DesktopRect } from "../../../platform/desktop-area.ts";
import { isOnScreen, onScreensChange, primaryScreen, screenOf } from "../../../platform/screens.ts";
import {
  windowEffects,
  type WindowWobbleGesture,
} from "../../../platform/renderer/window-effects.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";
import type { DesktopWindowRegistration, DesktopWindowSystem } from "./desktop-window-system.ts";
import { WINDOW_Z } from "./window-system-constants.ts";
import { windowSystem as frameSystem } from "../../../gui/internal/widgets/window.ts";
export { TOPIC_WINDOWS_CHANGED, TOPIC_WINDOW_OPENED } from "./window-system-events.ts";

export const Z = WINDOW_Z;

/** Put the desktop in front: every window goes inactive, as a press on the
 *  empty desktop does. The desktop calls it when it takes the focus (a press
 *  on an icon too), so the arrows it then owns are not deferred to a window
 *  still drawn active. A modal keeps its window active. */
export function deactivateAllWindows(): void {
  if (!hasDesktopWindowSystem()) return;
  const system = desktopWindowSystem();
  if (!system.modalityState().modalOpen) system.deactivateDesktop();
}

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
const sameRect = (a: DesktopRect, b: DesktopRect) =>
  a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
export interface WorkingArea {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}
/** The room for windows on the screen `at` is on (the primary, when left
 *  out), less the host's safe area (`viewportSafeArea()`: iOS's status bar,
 *  home indicator, notch) and every strut. A strut is measured from the safe
 *  area's edge, not the screen's; the struts are the taskbar's, and it is on
 *  the primary screen. */
export function workingArea(at?: DesktopRect): WorkingArea {
  const primary = primaryScreen();
  const screen = at ? screenOf(at) : primary;
  const safe = viewportSafeArea();
  let top = screen.top + safe.top,
    left = screen.left + safe.left,
    right = screen.left + screen.width - safe.right,
    bottom = screen.top + screen.height - safe.bottom;
  for (const strut of sameRect(screen, primary) ? struts : []) {
    const px = typeof strut.size === "function" ? strut.size() : strut.size;
    if (strut.edge === "top") top += px;
    if (strut.edge === "bottom") bottom -= px;
    if (strut.edge === "left") left += px;
    if (strut.edge === "right") right -= px;
  }
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}
/**
 * A maximized window's frame: the working area grown by the frame's edge on
 * every side, so the edge lies just past the area, off the screen or under
 * the taskbar, and the content fills the area exactly. The frame keeps its
 * edge, so a maximize slides it out of view and a restore slides it back,
 * instead of the edge popping off at one end of the animation.
 */
export function maximizedRect(
  semanticWindow: Window,
  wa: WorkingArea = workingArea(semanticWindow.frame()),
): { left: number; top: number; width: number; height: number } {
  const edge = frameSystem(semanticWindow).frameEdge();
  return {
    left: wa.left - edge,
    top: wa.top - edge,
    width: wa.width + 2 * edge,
    height: wa.height + 2 * edge,
  };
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
const roomListeners = new Set<() => void>();
/** Hears that the room for windows (`workingArea`) may be another. */
export function onWorkingAreaChange(listener: () => void): () => void {
  roomListeners.add(listener);
  return () => {
    roomListeners.delete(listener);
  };
}
function onChrome(): void {
  clampAllWindows();
  reapplyMaximized();
  for (const listener of roomListeners) listener();
}

/** A strut's `size` function now answers differently (the taskbar laid
 *  out, a safe area moved): windows are kept in the new work area, as when
 *  a strut is reserved or released. */
export function strutsChanged(): void {
  onChrome();
}

/** Whether a work area has room for a window at all. One without (the
 *  viewport not measured yet, or a strut read before its owner was laid
 *  out and claiming the whole screen, #2888) is no screen to keep windows
 *  in: clamping to it would pin every window to its top edge for good. */
function hasRoom(wa: WorkingArea): boolean {
  return wa.width > 0 && wa.height > 0;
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
export function windowRegistration(semanticWindow: Window): DesktopWindowRegistration | null {
  return desktopWindowSystem().registration(semanticWindow);
}

let revealHook: ((frame: Window) => boolean | undefined) | null = null;
export function setWindowRevealHook(fn: (frame: Window) => boolean | undefined): () => void {
  revealHook = fn;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (revealHook === fn) revealHook = null;
  };
}
export function bringToFront(
  semanticWindow: Window,
  system: DesktopWindowSystem = desktopWindowSystem(),
): ReturnType<Window["applyFrameState"]> | null {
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
export function removeFromActiveStack(semanticWindow: Window): void {
  desktopWindowSystem().removeFromActiveStack(semanticWindow);
}
export function activeSemanticWindow(): Window | null {
  return desktopWindowSystem().activeWindow();
}
/** Where the window is that the user is in; null on the bare desktop. What the
 *  keyboard brings up belongs on that window's screen. */
export function activeWindowPlace(): DesktopRect | null {
  return activeSemanticWindow()?.frame() ?? null;
}
/** Mounted windows, most recently active first (minimized ones after). */
export function recentSemanticWindows(): Window[] {
  return desktopWindowSystem()
    .recentWindows()
    .filter((win) => win.lifecycle === "mounted");
}
export function activeWindowGroup(): string | null {
  return desktopWindowSystem().activeGroup();
}
export function notifyWindowDeactivated(semanticWindow: Window): void {
  desktopWindowSystem().notifyDeactivated(semanticWindow);
}
export function clampToViewport(
  semanticWindow: Window,
  left: number,
  top: number,
): { left: number; top: number } {
  const frame = semanticWindow.frame(),
    width = frame.width || 200,
    wa = workingArea({ left, top, width, height: frame.height || 100 });
  return {
    left: Math.max(wa.left - width + 50, Math.min(wa.right - 50, left)),
    top: Math.max(wa.top, Math.min(wa.bottom - 14, top)),
  };
}
/** The place nearest to a window's that shows all of it, or its top left
 *  corner where the screen is smaller. */
export function keepOnScreen(at: DesktopRect): { left: number; top: number } {
  const wa = workingArea(at);
  return {
    left: Math.max(wa.left, Math.min(Math.max(wa.left, wa.right - (at.width || 200)), at.left)),
    top: Math.max(wa.top, Math.min(Math.max(wa.top, wa.bottom - (at.height || 100)), at.top)),
  };
}
/** Where a remembered place puts a window: there, unless its title bar is on
 *  no screen any more (its monitor was unplugged). */
export function rememberedPlace<T extends RememberedRect>(rect: T): T {
  const { left, top, width, height } = rect;
  if (typeof left !== "number" || typeof top !== "number") return rect;
  const at = {
    left,
    top,
    width: typeof width === "number" ? width : 200,
    height: typeof height === "number" ? height : 100,
  };
  if (!hasRoom(workingArea()) || isOnScreen({ ...at, height: TITLE_REACH })) return rect;
  return { ...rect, ...keepOnScreen(at) };
}
type RememberedRect = Pick<
  ReturnType<ReturnType<typeof frameSystem>["authoredGeometry"]>,
  "left" | "top" | "width" | "height"
>;
/** How much of a window's top must be in reach for the user to move it. */
const TITLE_REACH = 20;
function clampAllWindows(): void {
  if (!hasRoom(workingArea())) return;
  for (const m of listSemanticWindows()) {
    const { minimized, maximized } = frameSystem(m).frameState();
    const { snapRegion, coversScreen } = windowAnimationState(m);
    if (maximized || snapRegion !== null || coversScreen) continue;
    if (minimized) {
      const own = frameSystem(m).authoredGeometry();
      const { left, top } = rememberedPlace(own);
      if (left !== own.left || top !== own.top) frameSystem(m).setFrameGeometry({ left, top });
      continue;
    }
    const f = m.frame(),
      { left, top } = keepOnScreen(f);
    if (left !== f.left || top !== f.top) m.setGeometry({ left, top });
  }
}
function reapplyMaximized(): void {
  if (!hasRoom(workingArea())) return;
  for (const m of listSemanticWindows()) {
    if (frameSystem(m).frameState().minimized) continue;
    const wa = workingArea(m.frame());
    if (frameSystem(m).frameState().maximized) m.setGeometry(maximizedRect(m, wa));
    const snapped = windowAnimationState(m).snapRegion;
    if (snapped) {
      const r = snapRectFor(snapped, wa);
      if (r) m.setGeometry(r);
    }
  }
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
  m.setGeometry(Object.fromEntries(Object.entries(opts).map(([k, v]) => [k, snap(v)])));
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
  const stopResize = onScreensChange(() => {
    onChrome();
    layout();
  });
  const first = listSemanticWindows().find(
    (win) => !frameSystem(win).frameState().minimized && !frameSystem(win).frameState().pinned,
  );
  if (first) desktopWindowSystem().bringToFront(first);
  return stopResize;
}

// Toolkit widgets that open or remember windows (DocumentLayout) place them
// in the work area and store a maximized/snapped window at its normal frame.
installDesktopArea({
  workArea: (at) => {
    const { left, top, width, height } = workingArea(at);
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
