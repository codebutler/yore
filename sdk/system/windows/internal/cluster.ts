import { propertyAt } from "../../../std/record.ts";
import { widgetKernel } from "../../../gui/internal/widget-kernel-access.ts";
// Semantic cluster policy. Dock placement and drag values are expressed in
// Window operations; the renderer owns all native frame realization.

import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowFrameNode } from "../../../gui/internal/window-frame/frame-node.ts";
import { desktopWindowSystem } from "./desktop-window-binding.ts";
import { isWindowUserClosed, setWindowUserClosed } from "./window-policy-state.ts";
import { windowAnimationState } from "./window-state.ts";
import {
  coveredSide,
  dockAlign,
  dockSide,
  type CoveredSide,
  type WindowGroupPlace,
} from "../../../platform/window-group.ts";
import { registerDragCompanions, registerReflowCluster } from "./index.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { toDevicePixel } from "../../../platform/renderer/window-frame-math.ts";

interface DockState {
  target: string | null;
  side: string;
  align: string;
  fitHeight: boolean;
  fitWidth: boolean;
}
const docks = new WeakMap<Window, DockState>();
function dock(win: Window): DockState {
  let state = docks.get(win);
  if (!state) {
    const options = widgetKernel(windowFrameNode(win)).state.content.windowFrame;
    if (!options) throw new Error("A cluster member must have a window frame");
    state = {
      target: options.dockTo ?? null,
      side: options.dockSide ?? "bottom",
      align: options.dockAlign ?? "start",
      fitHeight: !!options.dockFitHeight,
      fitWidth: options.dockFitWidth !== false,
    };
    docks.set(win, state);
  }
  return state;
}
/** The names of windows another program's, whose own title is not one. */
const names = new WeakMap<Window, string>();

/** How `win` belongs to its group. */
export function windowGroupPlace(win: Window): WindowGroupPlace | null {
  const group = windowSystem(win).group();
  if (!group) return null;
  const { target, side, align, fitHeight, fitWidth } = dock(win);
  return {
    name: title(win),
    group,
    lead: windowSystem(win).isGroupLead(),
    dockTo: target,
    side: dockSide(side),
    align: dockAlign(align),
    fitHeight,
    fitWidth,
  };
}

/** Makes a window that is open already a member of a group, and docks it;
 *  where the user docked it before wins. `covered` hears which of its edges is
 *  not to be drawn, for the program that draws its frame. */
export function joinWindowGroup(
  win: Window,
  place: WindowGroupPlace,
  covered: (side: CoveredSide) => void,
): void {
  const { group, lead } = place;
  if (windowSystem(win).group()) return;
  frameDrawers.set(win, { last: undefined, covered });
  names.set(win, place.name);
  docks.set(win, {
    target: place.dockTo,
    side: place.side,
    align: place.align,
    fitHeight: place.fitHeight,
    fitWidth: place.fitWidth,
  });
  win.appearance({ group, groupLead: lead, independentClose: !lead });
  bindClusterDrag(win);
  restoreClusterDocks(group);
  // One whose neighbor is still to come is placed when that is there.
  if (members(group).every((each) => docked(each))) reflowCluster(group);
  // One of them is active already: they all are, and stand together.
  const system = desktopWindowSystem();
  const active = system.activeWindow();
  if (active && members(group).includes(active)) system.bringToFront(active);
}

/** Makes a window one of its own again: its program is gone, or shows it no
 *  more, and neither closes the others with it nor keeps it hidden for them. */
export function leaveWindowGroup(win: Window): void {
  const group = windowSystem(win).group();
  if (!group) return;
  coverEdge(win, null);
  frameDrawers.delete(win);
  names.delete(win);
  docks.delete(win);
  win.appearance({ group: null, groupLead: false, independentClose: false });
  markEdges(group);
}
function docked(win: Window): boolean {
  if (windowSystem(win).isGroupLead()) return true;
  const { target } = dock(win);
  return members(windowSystem(win).group() ?? "").some((each) => title(each) === target);
}
function setDock(win: Window, target: string, side: string, align?: string): void {
  Object.assign(dock(win), { target, side }, align ? { align } : {});
}
function setDetached(win: Window, detached: boolean): void {
  win.appearance({ detached });
  if (detached) coverEdge(win, null);
}
export function isClusterDetached(win: Window): boolean {
  return windowSystem(win).isGroupDetached();
}

const CELL = 10;
const DOCKS_KEY = (group: string) => `yore-docks:${group}`;
const OPEN_KEY = (group: string) => `yore-open:${group}`;
type DockSnapshot = Record<string, { dockTo: string; dockSide: string; dockAlign?: string }>;
function getJson(key: string): unknown {
  try {
    const value = readLocalStorage(key);
    return value == null ? null : JSON.parse(value);
  } catch {
    return null;
  }
}
function setJson(key: string, value: unknown): void {
  try {
    writeLocalStorage(key, JSON.stringify(value));
  } catch {}
}
function members(group: string): Window[] {
  return desktopWindowSystem()
    .windows()
    .filter((win) => windowSystem(win).group() === group);
}
function title(frame: Window): string {
  return names.get(frame) ?? frame.name();
}

export function restoreClusterDocks(group: string | null | undefined): void {
  if (!group) return;
  const saved = getJson(DOCKS_KEY(group));
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
  const all = members(group);
  for (const [name, value] of Object.entries(saved)) {
    const savedDock: unknown = value;
    if (
      !savedDock ||
      typeof savedDock !== "object" ||
      !("dockTo" in savedDock) ||
      typeof savedDock.dockTo !== "string"
    )
      continue;
    const side = "dockSide" in savedDock ? savedDock.dockSide : undefined;
    const align = "dockAlign" in savedDock ? savedDock.dockAlign : undefined;
    if (side != null && typeof side !== "string") continue;
    if (align != null && typeof align !== "string") continue;
    const frame = all.find((m) => title(m) === name);
    if (
      !frame ||
      windowSystem(frame).isGroupLead() ||
      !all.some((m) => title(m) === savedDock.dockTo)
    )
      continue;
    setDock(frame, savedDock.dockTo, side ?? "bottom", align ?? undefined);
  }
}
export function saveClusterOpenState(group: string | null | undefined): void {
  if (!group) return;
  const state: Record<string, 0 | 1> = {};
  for (const frame of members(group))
    if (!windowSystem(frame).isGroupLead()) state[title(frame)] = isWindowUserClosed(frame) ? 1 : 0;
  setJson(OPEN_KEY(group), state);
}
export function restoreClusterOpenState(group: string | null | undefined): void {
  if (!group) return;
  const saved = getJson(OPEN_KEY(group));
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
  const openState = saved as Record<string, unknown>;
  for (const frame of members(group))
    if (!windowSystem(frame).isGroupLead() && propertyAt(openState, title(frame)) != null) {
      const closed = !!openState[title(frame)];
      setWindowUserClosed(frame, closed);
      windowSystem(frame).applyFrameState({ closed });
    }
}
export function ensureDefaultDocks(group: string): void {
  const all = members(group),
    lead = all.find((m) => windowSystem(m).isGroupLead());
  if (!lead) return;
  const missing = all.filter(
    (m) => m !== lead && !dock(m).target && !windowSystem(m).isGroupDetached(),
  );
  missing.sort((a, b) => a.frame().top - b.frame().top);
  let parent = lead;
  for (const frame of missing) {
    setDock(frame, title(parent), "bottom");
    parent = frame;
  }
}
export function isDescendantOf(candidate: Window, ancestor: Window): boolean {
  const group = windowSystem(ancestor).group();
  if (!group) return false;
  const wanted = title(ancestor);
  let current: Window | undefined = candidate;
  const seen = new Set<Window>();
  while (current && dock(current).target && !seen.has(current)) {
    if (dock(current).target === wanted) return true;
    seen.add(current);
    const member: Window = current;
    current = members(group).find((m) => title(m) === dock(member).target);
  }
  return false;
}
export function collectDockSubtree(node: Window): Window[] {
  const group = windowSystem(node).group();
  if (!group) return [node];
  const all = members(group),
    out = [node];
  for (let i = 0; i < out.length; i++) {
    const parent = out[i];
    if (!parent) continue;
    for (const frame of all)
      if (
        !out.includes(frame) &&
        !windowSystem(frame).isGroupDetached() &&
        dock(frame).target === title(parent)
      )
        out.push(frame);
  }
  return out;
}
export function findDockTarget(
  dragged: Window,
): { target: Window; side: string; dist: number } | null {
  const group = windowSystem(dragged).group();
  if (!group) return null;
  const all = members(group).filter((m) => m !== dragged && !windowSystem(m).isGroupDetached());
  const d = dragged.frame();
  let best: { target: Window; side: string; dist: number } | null = null;
  const overlap = (a: number, b: number, c: number, e: number) => Math.min(b, e) - Math.max(a, c);
  for (const target of all) {
    if (isDescendantOf(target, dragged)) continue;
    const t = target.frame();
    const h = overlap(d.left, d.left + d.width, t.left, t.left + t.width),
      v = overlap(d.top, d.top + d.height, t.top, t.top + t.height);
    const candidates = [
      [h >= CELL * 3, Math.abs(d.top - (t.top + t.height)), "bottom"],
      [h >= CELL * 3, Math.abs(d.top + d.height - t.top), "top"],
      [v >= CELL * 3, Math.abs(d.left - (t.left + t.width)), "right"],
      [v >= CELL * 3, Math.abs(d.left + d.width - t.left), "left"],
    ] as const;
    for (const [ok, dist, side] of candidates)
      if (ok && dist <= CELL * 2 && (!best || dist < best.dist)) best = { target, side, dist };
  }
  return best;
}
export function saveClusterDocks(group: string): void {
  const snapshot: DockSnapshot = {};
  for (const frame of members(group)) {
    const state = dock(frame);
    if (!windowSystem(frame).isGroupLead() && state.target)
      snapshot[title(frame)] = {
        dockTo: state.target,
        dockSide: state.side,
        dockAlign: state.align,
      };
  }
  setJson(DOCKS_KEY(group), snapshot);
}

const size = (frame: Window) => {
  const f = frame.frame();
  return { w: f.width, h: f.height };
};
function placeDocked(child: Window, parent: Window): void {
  const p = parent.frame(),
    c = size(child),
    side = dock(child).side,
    align = dock(child).align;
  if (side === "top" || side === "bottom") {
    const left =
      align === "center"
        ? p.left + (p.width - c.w) / 2
        : align === "end"
          ? p.left + p.width - c.w
          : p.left;
    child.setGeometry({
      left,
      top: side === "top" ? p.top - c.h : p.top + p.height,
      ...(align === "start" && dock(child).fitWidth ? { width: p.width } : {}),
    });
  } else {
    const top =
      align === "center"
        ? p.top + (p.height - c.h) / 2
        : align === "end"
          ? p.top + p.height - c.h
          : p.top;
    child.setGeometry({ top, left: side === "left" ? p.left - c.w : p.left + p.width });
  }
}
const coveredEdges = new WeakMap<
  Window,
  {
    key: "borderTop" | "borderBottom" | "borderLeft" | "borderRight";
    prior: ReturnType<typeof windowFrameNode>["state"]["paint"]["borderTop"];
  }
>();
/** The programs that draw these windows' frames, and what each was last told. */
const frameDrawers = new WeakMap<
  Window,
  { last: CoveredSide | undefined; readonly covered: (side: CoveredSide) => void }
>();
/** Windows another desktop docks: only it knows where they lie. */
const dockedElsewhere = new WeakSet<Window>();

/** Draws `win`'s frame as the desktop that docks it says, and no longer as its
 *  own process would have it lie. */
export function coverEdgeAsDocked(win: Window, side: CoveredSide): void {
  dockedElsewhere.add(win);
  hideEdge(win, side);
}
function coverEdge(win: Window, side: string | null): void {
  if (dockedElsewhere.has(win)) return;
  const drawer = frameDrawers.get(win);
  if (!drawer) {
    hideEdge(win, side);
    return;
  }
  const now = coveredSide(side ?? "");
  if (now === drawer.last) return;
  drawer.last = now;
  drawer.covered(now);
}
function hideEdge(win: Window, side: string | null): void {
  const frame = windowFrameNode(win);
  const key =
    side === "bottom"
      ? "borderTop"
      : side === "top"
        ? "borderBottom"
        : side === "right"
          ? "borderLeft"
          : side === "left"
            ? "borderRight"
            : null;
  const old = coveredEdges.get(win);
  if (old?.key === key) return;
  if (old) {
    widgetKernel(frame).paint({ [old.key]: old.prior });
    coveredEdges.delete(win);
  }
  // The one realization of a covered edge for every renderer: the frame's own
  // retained border paint. (A mobile cluster's separator still draws its top
  // rule over this — the DOM keeps that one as a mobile style.)
  if (key) {
    coveredEdges.set(win, { key, prior: widgetKernel(frame).state.paint[key] });
    // Retained paint takes a ThemeColor, not a Color.
    widgetKernel(frame).paint({
      [key]: { color: { rgb: [0, 0, 0], opacity: 0 }, width: 0, pattern: "solid" },
    });
  }
}
function markEdgeCoverage(child: Window, all: Window[]): void {
  const side = dock(child).side,
    c = child.frame(),
    horiz = side === "top" || side === "bottom",
    start = horiz ? c.left : c.top,
    end = horiz ? c.left + c.width : c.top + c.height,
    edge =
      side === "bottom"
        ? c.top
        : side === "top"
          ? c.top + c.height
          : side === "right"
            ? c.left
            : c.left + c.width;
  const intervals: Array<[number, number]> = [];
  for (const n of all) {
    const { minimized, closed } = windowSystem(n).frameState();
    if (n === child || minimized || closed) continue;
    const f = n.frame(),
      ns = size(n),
      nEdge =
        side === "bottom"
          ? f.top + ns.h
          : side === "top"
            ? f.top
            : side === "right"
              ? f.left + ns.w
              : f.left,
      a = horiz ? f.left : f.top,
      b = horiz ? f.left + ns.w : f.top + ns.h;
    if (Math.abs(nEdge - edge) <= 2 && Math.min(end, b) > Math.max(start, a))
      intervals.push([Math.max(start, a), Math.min(end, b)]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  let cursor = start;
  for (const [a, b] of intervals) {
    if (a > cursor + 2) break;
    cursor = Math.max(cursor, b);
  }
  coverEdge(child, cursor >= end - 2 ? side : null);
}
/** Works out which edges the members of `group` draw, where they lie now. */
function markEdges(group: string): void {
  const all = members(group).filter((win) => !windowSystem(win).isGroupDetached());
  for (const win of all) if (!windowSystem(win).isGroupLead()) markEdgeCoverage(win, all);
}
function fitColumnHeight(child: Window, all: Window[]): void {
  if (!dock(child).fitHeight) return;
  const side = dock(child).side;
  if (side !== "left" && side !== "right") return;
  const parent = all.find((frame) => title(frame) === dock(child).target);
  if (!parent) return;
  const childFrame = child.frame();
  const boundary = side === "right" ? childFrame.left : childFrame.left + size(child).w;
  const column = [parent];
  let current = parent;
  for (;;) {
    const next = all.find(
      (frame) => dock(frame).side === "bottom" && dock(frame).target === title(current),
    );
    if (
      !next ||
      column.includes(next) ||
      windowSystem(next).frameState().minimized ||
      windowSystem(next).frameState().closed
    )
      break;
    const nextFrame = next.frame();
    const underlaps =
      side === "right"
        ? nextFrame.left + size(next).w > boundary + 2
        : nextFrame.left < boundary - 2;
    if (underlaps) break;
    column.push(next);
    current = next;
  }
  const last = column[column.length - 1];
  if (!last) return;
  child.setGeometry({
    height: Math.max(0, Math.round(last.frame().top + size(last).h - childFrame.top)),
  });
}
export function reflowCluster(group: string | null | undefined): void {
  if (!group) return;
  ensureDefaultDocks(group);
  for (const frame of members(group))
    if (windowSystem(frame).isGroupDetached()) coverEdge(frame, null);
  const all = members(group).filter((m) => !windowSystem(m).isGroupDetached()),
    lead = all.find((m) => windowSystem(m).isGroupLead());
  if (!lead) return;
  const placed = new Set([lead]),
    queue = [lead];
  while (queue.length) {
    const parent = queue.shift();
    if (!parent) break;
    for (const child of all)
      if (!placed.has(child) && dock(child).target === title(parent)) {
        placeDocked(child, parent);
        placed.add(child);
        queue.push(child);
      }
  }
  for (const child of all) if (child !== lead) fitColumnHeight(child, all);
  markEdges(group);
}
registerReflowCluster(reflowCluster);

// The windows each in-flight drag is carrying, dragged window first. Read by
// the wobbly decoration (bound after this policy) so the group jiggles as one.
const activeDrags = new WeakMap<Window, readonly Window[]>();
registerDragCompanions((win) => activeDrags.get(win) ?? [win]);

export function bindClusterDrag(frame: Window): void {
  let starts: Array<{ frame: Window; left: number; top: number }> | null = null;
  let head: { left: number; top: number } | null = null;
  frame.own(
    windowSystem(frame).onFrameEvent((event) => {
      if (event.type === "drag-start") {
        const group = windowSystem(frame).group();
        if (!group) return;
        ensureDefaultDocks(group);
        const subtree = collectDockSubtree(frame);
        if (!windowSystem(frame).isGroupLead()) {
          for (const m of subtree) if (!windowSystem(m).isGroupLead()) setDetached(m, true);
          // What it covered of the others' edges is theirs to draw again.
          markEdges(group);
        }
        head = event.gesture.frame;
        starts = subtree.map((m) => ({ frame: m, left: m.frame().left, top: m.frame().top }));
        activeDrags.set(
          frame,
          starts.map((s) => s.frame),
        );
        for (const s of starts) if (s.frame !== frame) windowSystem(s.frame).setCarried("carried");
      }
      // A carried member follows the lead's delta on the device-pixel grid,
      // as the lead does (`windowDragPosition`): a member at an odd CSS px
      // offset from the lead would otherwise land between device pixels at
      // a fractional scale and re-record its raster every frame. The grid is
      // the one the lead's renderer placed the step on, carried by the
      // event, so the two can never disagree.
      if (event.type === "drag-move" && starts) {
        const { scale } = event.gesture;
        for (const s of starts)
          if (s.frame !== frame)
            s.frame.setGeometry({
              left: toDevicePixel(s.left + event.gesture.delta.x, scale),
              top: toDevicePixel(s.top + event.gesture.delta.y, scale),
            });
      }
      if (event.type === "drag-end" && starts && head) {
        const captured = starts,
          delta = {
            x: event.gesture.frame.left - head.left,
            y: event.gesture.frame.top - head.top,
          };
        starts = null;
        head = null;
        activeDrags.delete(frame);
        for (const s of captured) {
          if (s.frame !== frame) {
            // Settled in whole CSS px, as the lead settles.
            s.frame.setGeometry({
              left: Math.round(s.left + delta.x),
              top: Math.round(s.top + delta.y),
            });
            windowSystem(s.frame).setCarried("settling");
            s.frame.own(
              widgetKernel(s.frame)
                .requireEnvironment()
                .services.scheduler.delay(200, () => windowSystem(s.frame).setCarried(null)),
            );
          }
        }
        const group = windowSystem(frame).group();
        if (group && windowSystem(frame).isGroupDetached()) {
          const hit = findDockTarget(frame);
          if (hit) {
            setDock(frame, title(hit.target), hit.side);
            for (const s of captured) setDetached(s.frame, false);
            reflowCluster(group);
            saveClusterDocks(group);
          }
        }
        for (const s of captured)
          if (s.frame !== frame) {
            windowAnimationState(s.frame).snapRegion = null;
            windowSystem(s.frame).settleGeometry();
          }
      }
    }),
  );
  frame.own(() => activeDrags.delete(frame));
  // One closed or shown again on its own, by whatever way: the others draw the
  // edges it covered, or leave them to it. When the group goes as a whole, it
  // goes as it is.
  frame.onShowingChange(() => {
    const group = windowSystem(frame).group();
    if (group && members(group).some((win) => windowSystem(win).isGroupLead() && win.isShowing()))
      markEdges(group);
  });
}
