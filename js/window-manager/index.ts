// DOM-free window policy. Native frames are opaque platform capabilities;
// browser realization lives in sdk/platform/renderer.

import { CELL } from "../state.ts";
import { pushHandler } from "../keyboard.ts";
import { emit as busEmit } from "../bus.ts";
import { snapEnabled } from "../window-snap-prefs.ts";
import { isMobile } from "../mobile.ts";
import { viewport, onViewportResize } from "../../sdk/platform/viewport.ts";
import { WindowHandle } from "../../sdk/platform/window.ts";
import { semanticWindowForHandle } from "./semantic-window.ts";
import { nativeWindowHandle } from "./semantic-window.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { WindowFrameEvent } from "../../sdk/platform/renderer/window-frame-contract.ts";
import {
  registerDesktopPointerBridge,
  registerWindowFrameOwnerBridge,
  registerWindowFrameDetachBridge,
} from "../../sdk/platform/renderer/window-frame-renderer.ts";
import { setDialogWorkingAreaProvider } from "../../sdk/platform/renderer/dialog-host.ts";
import { clearWindowPolicyState } from "./window-policy-state.ts";

export const TOPIC_WINDOWS_CHANGED = "yore.windows.changed";
export const TOPIC_WINDOW_OPENED = "yore.window.opened";
type WindowIdentity = WindowHandle | Window;
function frameOf(value: WindowIdentity): WindowHandle {
  return nativeWindowHandle(value);
}
export const Z = Object.freeze({
  background: 0,
  desktop: 10,
  sticky: 50,
  windowBase: 100,
  alwaysOnTop: 700,
  modal: 800,
  taskbar: 1000,
  vignette: 1800,
  dialog: 100500,
  saver: 100600,
  lock: 100700,
});
let nextWin = Z.windowBase;
export function nextWindowZ(): number {
  nextWin++;
  if (nextWin >= Z.alwaysOnTop) nextWin = Z.windowBase;
  return nextWin;
}
let nextSticky = Z.sticky;
export function nextStickyZ(): number {
  nextSticky++;
  if (nextSticky >= Z.windowBase) nextSticky = Z.sticky + 1;
  return nextSticky;
}
let nextAlwaysOnTop = Z.alwaysOnTop;
export function nextAlwaysOnTopZ(): number {
  nextAlwaysOnTop++;
  if (nextAlwaysOnTop >= Z.modal) nextAlwaysOnTop = Z.alwaysOnTop + 1;
  return nextAlwaysOnTop;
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

const windows = new Set<WindowHandle>();
// Owner relationships are window policy state, not renderer attributes. The
// renderer resolves semantic owner ids at its boundary and reports the
// interned handles here, where activation can keep owners below their owned
// dialogs without exposing native elements to programs.
const windowOwners = new WeakMap<WindowHandle, WindowHandle>();
const flagDisposers = new WeakMap<WindowHandle, () => void>();
function emitChange(): void {
  busEmit(TOPIC_WINDOWS_CHANGED);
}
export function registerWindow(frame: WindowHandle): void {
  if (windows.has(frame)) return;
  windows.add(frame);
  flagDisposers.set(frame, frame.onFlagsChange(emitChange));
  busEmit(TOPIC_WINDOW_OPENED, frame);
  emitChange();
}
export function unregisterWindow(frame: WindowHandle): void {
  if (!windows.delete(frame)) return;
  flagDisposers.get(frame)?.();
  flagDisposers.delete(frame);
  windowOwners.delete(frame);
  clearWindowPolicyState(frame);
  emitChange();
}
export function listWindowHandles(): WindowHandle[] {
  return [...windows];
}
export function listSemanticWindows(): Window[] {
  return listWindowHandles()
    .map(semanticWindowForHandle)
    .filter((v): v is Window => v !== null);
}

let activeStack: WindowHandle[] = [];
let revealHook: ((frame: WindowHandle) => boolean | void) | null = null;
export function setWindowRevealHook(fn: (frame: WindowHandle) => boolean | void): void {
  revealHook = fn;
}
function members(frame: WindowHandle): WindowHandle[] {
  const group = frame.group();
  return group ? listWindowHandles().filter((m) => m.group() === group) : [frame];
}
function shadows(a: WindowHandle, b: WindowHandle): boolean {
  const x = a.frame(),
    y = b.frame(),
    s = 2;
  return (
    (y.left < x.left + x.width + s &&
      y.left + y.width > x.left + x.width &&
      y.top < x.top + x.height + s &&
      y.top + y.height > x.top + s) ||
    (y.left < x.left + x.width + s &&
      y.left + y.width > x.left + s &&
      y.top < x.top + x.height + s &&
      y.top + y.height > x.top + x.height)
  );
}
function shadowOrder(input: WindowHandle[]): WindowHandle[] {
  if (input.length < 2) return input;
  const indeg = new Map(input.map((m) => [m, 0]));
  const edges = new Map(input.map((m) => [m, [] as WindowHandle[]]));
  for (const a of input)
    for (const b of input)
      if (a !== b && shadows(a, b)) {
        edges.get(a)!.push(b);
        indeg.set(b, indeg.get(b)! + 1);
      }
  const ready = input.filter((m) => indeg.get(m) === 0),
    out: WindowHandle[] = [];
  while (ready.length) {
    const m = ready.shift()!;
    out.push(m);
    for (const b of edges.get(m)!) if (indeg.set(b, indeg.get(b)! - 1).get(b) === 0) ready.push(b);
  }
  return out.length === input.length ? out : input;
}
function ownerChain(frame: WindowHandle): WindowHandle[] {
  const chain: WindowHandle[] = [];
  const seen = new Set<WindowHandle>();
  for (
    let owner = windowOwners.get(frame);
    owner && !seen.has(owner);
    owner = windowOwners.get(owner)
  ) {
    seen.add(owner);
    if (!windows.has(owner)) break;
    chain.unshift(owner);
  }
  return chain;
}
function ownedDescendants(frame: WindowHandle): WindowHandle[] {
  const out: WindowHandle[] = [];
  let frontier = [frame];
  while (frontier.length) {
    const next: WindowHandle[] = [];
    for (const candidate of windows) {
      if (candidate === frame || out.includes(candidate)) continue;
      const owner = windowOwners.get(candidate);
      if (!owner || !frontier.includes(owner)) continue;
      out.push(candidate);
      next.push(candidate);
    }
    frontier = next;
  }
  return out;
}
export function bringToFront(value: WindowIdentity): void {
  const frame = frameOf(value);
  if (!windows.has(frame)) return;
  if (revealHook && frame.flag("offDesktop")) revealHook(frame);
  const group = members(frame);
  const ordered = group.some((member) => member.independentStack())
    ? [...group.filter((member) => member !== frame), frame]
    : shadowOrder(
        group
          .slice()
          .sort((a, b) => a.frame().left + a.frame().top - b.frame().left - b.frame().top),
      );
  const orderedSet = new Set(ordered);
  const raiseUnder = ownerChain(frame).filter((owner) => !orderedSet.has(owner));
  const raiseOver = ownedDescendants(frame).filter((owned) => !orderedSet.has(owned));
  for (const item of windows) {
    if (!orderedSet.has(item) && item.flag("active")) item.setFlags({ active: false });
  }
  for (const item of [...raiseUnder, ...ordered, ...raiseOver]) {
    item.setFrame({
      zIndex: item.pinned()
        ? nextStickyZ()
        : item.alwaysOnTop()
          ? nextAlwaysOnTopZ()
          : nextWindowZ(),
    });
    if (orderedSet.has(item)) {
      item.setFlags({ active: true, attention: false });
      activeStack = activeStack.filter((m) => m !== item);
      activeStack.push(item);
    }
  }
  syncActiveAppHandler(frame);
}
export const activateWindow = bringToFront;
export function focusPrevious(): void {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const m = activeStack[i];
    if (!m.pinned() && !m.flag("offDesktop") && !m.flag("minimized") && windows.has(m)) {
      bringToFront(m);
      return;
    }
  }
  const visible = listWindowHandles().filter(
    (m) => !m.pinned() && !m.flag("offDesktop") && !m.flag("minimized"),
  );
  visible.sort((a, b) => Number(b.frameStyle().zIndex) - Number(a.frameStyle().zIndex));
  if (visible[0]) bringToFront(visible[0]);
}
export function removeFromActiveStack(value: WindowIdentity): void {
  const frame = frameOf(value);
  activeStack = activeStack.filter((m) => m !== frame);
  clearAppHandlerIf(frame);
}
export function activeWindow(): WindowHandle | null {
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const m = activeStack[i];
    if (windows.has(m) && !m.pinned() && !m.flag("minimized")) return m;
  }
  return null;
}
export function activeWindowHandle(): WindowHandle | null {
  return activeWindow();
}
export function activeWindowGroup(): string | null {
  return activeWindow()?.group() ?? null;
}
export function frontmostWindow(app: string): WindowHandle | null {
  for (let i = activeStack.length - 1; i >= 0; i--)
    if (windows.has(activeStack[i]) && activeStack[i].app() === app) return activeStack[i];
  const all = listWindowHandles().filter((m) => m.app() === app && !m.flag("closed"));
  return all.find((m) => !m.flag("minimized")) ?? all.at(-1) ?? null;
}

let activeAppHandler: { frame: WindowHandle; unregister: () => void } | null = null;
function syncActiveAppHandler(frame: WindowHandle): void {
  const lead = frame.group() ? (members(frame).find((m) => m.clusterLead()) ?? frame) : frame;
  if (activeAppHandler?.frame === lead) return;
  activeAppHandler?.unregister();
  activeAppHandler = null;
  const fn = lead.keyHandler();
  if (fn)
    activeAppHandler = {
      frame: lead,
      unregister: pushHandler(`app:${lead.name() || "window"}`, fn),
    };
}
function clearAppHandlerIf(frame: WindowHandle): void {
  if (activeAppHandler?.frame === frame) {
    activeAppHandler.unregister();
    activeAppHandler = null;
  }
}
export function notifyWindowDeactivated(value: WindowIdentity): void {
  clearAppHandlerIf(frameOf(value));
}
export function syncWindowKeyHandler(value: WindowIdentity): void {
  const frame = frameOf(value);
  if (frame.flag("active")) syncActiveAppHandler(frame);
}

export function clampToViewport(
  frame: WindowHandle,
  left: number,
  top: number,
): { left: number; top: number } {
  const width = frame.offsetSize().width || frame.frame().width || 200,
    wa = workingArea();
  return {
    left: Math.max(wa.left - width + 50, Math.min(wa.right - 50, left)),
    top: Math.max(wa.top, Math.min(wa.bottom - 14, top)),
  };
}
function clampAllWindows(): void {
  const wa = workingArea();
  for (const m of windows) {
    if (m.flag("minimized") || m.flag("maximized") || m.flag("snapped")) continue;
    const f = m.frame(),
      left = Math.max(wa.left, Math.min(Math.max(wa.left, wa.right - (f.width || 200)), f.left)),
      top = Math.max(wa.top, Math.min(Math.max(wa.top, wa.bottom - (f.height || 100)), f.top));
    if (left !== f.left || top !== f.top) m.setFrame({ left, top });
  }
}
function reapplyMaximized(): void {
  const wa = workingArea();
  for (const m of windows) {
    if (m.flag("minimized")) continue;
    if (m.flag("maximized")) {
      m.setFrame({ left: wa.left, top: wa.top, width: wa.width, height: wa.height });
      if (!isMobile()) m.applyHeight(wa.height);
    }
    if (m.flag("snapped")) {
      const r = snapRectFor(m.snapRegion() ?? "", wa);
      if (r) {
        m.setFrame(r);
        if (!isMobile()) m.applyHeight(r.height);
      }
    }
  }
}

export function bindWindowFrame(semanticWindow: Window, frame: WindowHandle): void {
  registerWindow(frame);
  frame.onDisconnect(() => unregisterWindow(frame));
  semanticWindow.setGeometry({
    zIndex: frame.pinned()
      ? nextStickyZ()
      : frame.alwaysOnTop()
        ? nextAlwaysOnTopZ()
        : nextWindowZ(),
  });
  semanticWindow.setDragClamp((left, top) => clampToViewport(frame, left, top));
  semanticWindow.setSnapToGrid(snapEnabled);
  semanticWindow.onFrameEvent((event: WindowFrameEvent) => {
    if (event.type === "intent") {
      if (event.intent.type === "activate") bringToFront(frame);
      if (event.intent.type === "collapse") semanticWindow.toggleCollapse();
      if (event.intent.type === "key-handler-changed") syncWindowKeyHandler(frame);
    }
    if (event.type === "geometry-settled") frame.emitGeomSettled();
  });
}
export const snap = (value: number): number => Math.round(value / CELL) * CELL;
export function setWindowGeom(
  title: string,
  opts: { left?: number; top?: number; width?: number; height?: number },
  group: string | null = null,
): void {
  const m = listWindowHandles().find(
    (x) => x.name() === title && (group == null || x.group() === group),
  );
  if (!m || m.flag("maximized")) return;
  m.setFrame(Object.fromEntries(Object.entries(opts).map(([k, v]) => [k, snap(v as number)])));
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
  const m = listWindowHandles().find(
    (x) => x.name() === title && (group == null || x.group() === group),
  );
  if (!m) return;
  const f = m.frameStyle();
  m.setFrame({
    ...(opts.width != null && !f.width ? { width: snap(opts.width) } : {}),
    ...(opts.height != null && !f.height ? { height: snap(opts.height) } : {}),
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
export function init(): void {
  layout();
  onViewportResize(() => {
    onChrome();
    layout();
  });
  const first = listWindowHandles().find((m) => !m.flag("minimized") && !m.pinned());
  if (first) first.setFlags({ active: true });
}

registerWindowFrameDetachBridge((frame) => {
  removeFromActiveStack(frame);
  unregisterWindow(frame);
  busEmit("yore.window.closed", frame);
});
registerWindowFrameOwnerBridge((frame, owner) => {
  if (owner === null || owner === frame) {
    windowOwners.delete(frame);
    return;
  }
  for (
    let ancestor: WindowHandle | undefined = owner;
    ancestor;
    ancestor = windowOwners.get(ancestor)
  ) {
    if (ancestor === frame) return;
  }
  windowOwners.set(frame, owner);
});
registerDesktopPointerBridge(() => {
  for (const frame of windows) if (frame.flag("active")) frame.setFlags({ active: false });
});
setDialogWorkingAreaProvider(workingArea);
