// DOM-free window policy. Native frames are opaque platform capabilities;
// browser realization lives in sdk/platform/renderer.

import { CELL } from "./state.ts";
import { emit as busEmit } from "../../bus.ts";
import { snapEnabled } from "./window-snap-prefs.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { viewport, onViewportResize } from "../../../platform/viewport.ts";
import { WindowHandle } from "../../../platform/window.ts";
import {
  applyFrameStateFor,
  frameStateFor,
  nativeWindowHandle,
  semanticWindowForHandle,
} from "./semantic-window.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { WindowFrameEvent } from "../../../platform/renderer/window-frame-contract.ts";
import {
  registerDesktopPointerBridge,
  registerWindowFrameOwnerBridge,
  registerWindowFrameDetachBridge,
} from "../../../platform/renderer/window-frame-renderer.ts";
import { setDialogWorkingAreaProvider } from "../../../platform/renderer/dialog-host.ts";
import {
  windowEffects,
  type WindowWobbleGesture,
} from "../../../platform/renderer/window-effects.ts";
import { fxEnabled } from "../../appearance/internal/window-effects.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { clearWindowPolicyState } from "./window-policy-state.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

export const TOPIC_WINDOWS_CHANGED = "yore.windows.changed";
export const TOPIC_WINDOW_OPENED = "yore.window.opened";
type WindowIdentity = WindowHandle | Window;
function frameOf(value: WindowIdentity): WindowHandle {
  return nativeWindowHandle(value);
}
/** The desktop z table (sdk/platform/z-bands.ts), re-exported for window
 *  policy callers. */
export const Z = Z_LAYERS;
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
  // Wrap before the dock guides, so a drag compass always paints on top.
  if (nextAlwaysOnTop >= Z.dockGuide) nextAlwaysOnTop = Z.alwaysOnTop + 1;
  return nextAlwaysOnTop;
}

let clusterReflow: ((group: string) => void) | null = null;
export function registerReflowCluster(fn: (group: string) => void): void {
  clusterReflow = fn;
}
export function reflowCluster(group: string): void {
  clusterReflow?.(group);
}

// Which windows a drag carries along with `frame` (itself first). The cluster
// policy owns docking, so it registers the answer — same seam as reflow, to
// keep index.ts from importing cluster.ts (which imports this module).
let dragCompanions: ((frame: WindowHandle) => readonly WindowHandle[]) | null = null;
export function registerDragCompanions(fn: (frame: WindowHandle) => readonly WindowHandle[]): void {
  dragCompanions = fn;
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
let activationOperation = 0;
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
  flagDisposers.set(
    frame,
    frame.onFlagsChange(() => {
      // Transitional native markers still feed window-list consumers while
      // their deferred policy/presentation debts are migrated. Accepted
      // semantic activation owns input-lead selection independently.
      emitChange();
    }),
  );
  busEmit(TOPIC_WINDOW_OPENED, frame);
  emitChange();
}
export function unregisterWindow(frame: WindowHandle): void {
  if (!windows.delete(frame)) return;
  activationOperation++;
  clearAppHandlerIf(frame);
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
  // A window removed from the DOM by something other than its handle leaves
  // the registry only once the disconnect observer runs; skip it until then,
  // since its semantic Window is already unmounted and cannot answer.
  return listWindowHandles()
    .map(semanticWindowForHandle)
    .filter((v): v is Window => v !== null && v.lifecycle === "mounted");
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
export function bringToFront(value: WindowIdentity): ReturnType<typeof applyFrameStateFor> | null {
  const frame = frameOf(value);
  if (!windows.has(frame)) return null;
  const operation = ++activationOperation;
  const ownsOperation = () => operation === activationOperation && windows.has(frame);
  if (revealHook && frameStateFor(frame).offDesktop) revealHook(frame);
  if (!ownsOperation()) return null;
  const group = members(frame);
  // An independently stacked group raises the clicked window to its top --
  // except over windows it owns, which stay above it (a Win32 modal dialog
  // in the same app group as its owner must not be covered by that owner).
  const ownedInGroup = new Set(ownedDescendants(frame).filter((owned) => group.includes(owned)));
  const ordered = group.some((member) => member.independentStack())
    ? [
        ...group.filter((member) => member !== frame && !ownedInGroup.has(member)),
        frame,
        ...group.filter((member) => ownedInGroup.has(member)),
      ]
    : shadowOrder(
        group
          .slice()
          .sort((a, b) => a.frame().left + a.frame().top - b.frame().left - b.frame().top),
      );
  const orderedSet = new Set(ordered);
  const raiseUnder = ownerChain(frame).filter((owner) => !orderedSet.has(owner));
  const raiseOver = ownedDescendants(frame).filter((owned) => !orderedSet.has(owned));
  const deactivated: Array<ReturnType<typeof applyFrameStateFor>> = [];
  for (const item of windows) {
    if (!ownsOperation()) return null;
    if (!orderedSet.has(item) && frameStateFor(item).active) {
      const transition = applyFrameStateFor(item, { active: false });
      if (!transition.current() || !ownsOperation()) return null;
      deactivated.push(transition);
    }
  }
  const activated: Array<{
    item: WindowHandle;
    transition: ReturnType<typeof applyFrameStateFor>;
  }> = [];
  let frameTransition: ReturnType<typeof applyFrameStateFor> | null = null;
  for (const item of [...raiseUnder, ...ordered, ...raiseOver]) {
    if (!ownsOperation() || !windows.has(item)) return null;
    item.setFrame({
      zIndex: frameStateFor(item).pinned
        ? nextStickyZ()
        : item.alwaysOnTop()
          ? nextAlwaysOnTopZ()
          : nextWindowZ(),
    });
    if (!ownsOperation() || !windows.has(item)) return null;
    if (orderedSet.has(item)) {
      const transition = applyFrameStateFor(item, { active: true, attention: false });
      if (!transition.current() || !ownsOperation()) return null;
      if (item === frame) {
        frameTransition = transition;
      }
      activated.push({ item, transition });
    }
  }
  if (
    !frameTransition?.current() ||
    !ownsOperation() ||
    deactivated.some((transition) => !transition.current()) ||
    activated.some(({ transition }) => !transition.current())
  )
    return null;
  for (const { item } of activated) {
    activeStack = activeStack.filter((member) => member !== item);
    activeStack.push(item);
  }
  syncActiveAppHandler(frame);
  if (!frameTransition.current() || !ownsOperation()) return null;
  return {
    state: frameTransition.state,
    revision: frameTransition.revision,
    current: () =>
      frameTransition.current() &&
      ownsOperation() &&
      deactivated.every((transition) => transition.current()) &&
      activated.every(({ transition }) => transition.current()),
  };
}
export const activateWindow = bringToFront;
export function focusPrevious(): void {
  // A closed window is still minimized=false while it fades out (and a hidden
  // owned tool window stays that way until its owner returns); neither may be
  // handed focus.
  const eligible = (m: WindowHandle) => {
    const state = frameStateFor(m);
    return !state.pinned && !state.offDesktop && !state.minimized && !state.closed;
  };
  for (let i = activeStack.length - 1; i >= 0; i--) {
    const m = activeStack[i];
    if (windows.has(m) && eligible(m)) {
      bringToFront(m);
      return;
    }
  }
  const visible = listWindowHandles().filter(eligible);
  visible.sort((a, b) => authoredZ(b) - authoredZ(a));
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
    if (windows.has(m) && !frameStateFor(m).pinned && !frameStateFor(m).minimized) return m;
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
  const all = listWindowHandles().filter((m) => m.app() === app && !frameStateFor(m).closed);
  return all.find((m) => !frameStateFor(m).minimized) ?? all.at(-1) ?? null;
}

let selectedInputLead: Window | null = null;
function authoredZ(frame: WindowHandle): number {
  const semantic = semanticWindowForHandle(frame);
  return semantic ? (windowSystem(semantic).authoredGeometry().zIndex ?? 0) : 0;
}
function syncActiveAppHandler(frame: WindowHandle): void {
  const lead = frame.group() ? (members(frame).find((m) => m.clusterLead()) ?? frame) : frame;
  const semanticLead = semanticWindowForHandle(lead);
  if (selectedInputLead === semanticLead) return;
  if (selectedInputLead) windowSystem(selectedInputLead).selectInputLead(false);
  selectedInputLead = semanticLead;
  if (selectedInputLead) windowSystem(selectedInputLead).selectInputLead(true);
}
function clearAppHandlerIf(frame: WindowHandle): void {
  if (selectedInputLead !== semanticWindowForHandle(frame)) return;
  if (selectedInputLead) windowSystem(selectedInputLead).selectInputLead(false);
  selectedInputLead = null;
}
export function notifyWindowDeactivated(value: WindowIdentity): void {
  clearAppHandlerIf(frameOf(value));
}
export function clampToViewport(
  value: WindowIdentity,
  left: number,
  top: number,
): { left: number; top: number } {
  // Scripting's AppWindow.setBounds passes the semantic Window (app-dispatch).
  const frame = frameOf(value);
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
    if (frameStateFor(m).minimized || frameStateFor(m).maximized || m.flag("snapped")) continue;
    const f = m.frame(),
      left = Math.max(wa.left, Math.min(Math.max(wa.left, wa.right - (f.width || 200)), f.left)),
      top = Math.max(wa.top, Math.min(Math.max(wa.top, wa.bottom - (f.height || 100)), f.top));
    if (left !== f.left || top !== f.top) m.setFrame({ left, top });
  }
}
function reapplyMaximized(): void {
  const wa = workingArea();
  for (const m of windows) {
    if (frameStateFor(m).minimized) continue;
    if (frameStateFor(m).maximized) {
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
    zIndex: frameStateFor(frame).pinned
      ? nextStickyZ()
      : frame.alwaysOnTop()
        ? nextAlwaysOnTopZ()
        : nextWindowZ(),
  });
  windowSystem(semanticWindow).setDragClamp((left, top) => clampToViewport(frame, left, top));
  windowSystem(semanticWindow).setSnapToGrid(snapEnabled);
  // Bound last so a cluster drop snaps geometry before this decoration
  // releases — the settle then jiggles onto the docked/snapped rect.
  let wobble: WindowWobbleGesture | null = null;
  const endWobble = () => {
    wobble?.release();
    wobble = null;
  };
  windowSystem(semanticWindow).onFrameEvent((event: WindowFrameEvent) => {
    if (event.type === "intent") {
      if (event.intent.type === "activate") bringToFront(frame);
      if (event.intent.type === "collapse") windowSystem(semanticWindow).toggleCollapse();
    }
    // A docked cluster moves as one rigid body, so it wobbles as one: the
    // lead drags every attached window along; a dragged child detaches with
    // its own docked subtree. Resize reshapes only the one window.
    if (event.type === "drag-start" && fxEnabled("wobbly"))
      wobble = windowEffects().wobble(dragCompanions?.(frame) ?? [frame], event.gesture.pointer);
    if (event.type === "resize-start" && fxEnabled("wobbly"))
      wobble = windowEffects().wobble([frame], null);
    if (event.type === "drag-end" || event.type === "resize-end") endWobble();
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
  if (!m || frameStateFor(m).maximized) return;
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
  const semantic = semanticWindowForHandle(m);
  const f = semantic ? windowSystem(semantic).authoredGeometry() : null;
  if (!f) return;
  m.setFrame({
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
export function init(): void {
  layout();
  onViewportResize(() => {
    onChrome();
    layout();
  });
  const first = listWindowHandles().find(
    (m) => !frameStateFor(m).minimized && !frameStateFor(m).pinned,
  );
  if (first) {
    applyFrameStateFor(first, { active: true });
    syncActiveAppHandler(first);
  }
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
  const operation = ++activationOperation;
  const ownsOperation = () => operation === activationOperation;
  for (const frame of Array.from(windows)) {
    if (!ownsOperation() || !windows.has(frame)) return;
    if (!frameStateFor(frame).active) continue;
    const transition = applyFrameStateFor(frame, { active: false });
    if (!transition.current() || !ownsOperation()) return;
    notifyWindowDeactivated(frame);
    if (!transition.current() || !ownsOperation()) return;
  }
});
setDialogWorkingAreaProvider(workingArea);
