// Semantic cluster policy. Dock placement and drag values are expressed in
// WindowHandle operations; the renderer owns all native frame realization.

import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { WindowHandle } from "../../../platform/window.ts";
import { getWindowsInGroup, registerDragCompanions, registerReflowCluster } from "./index.ts";
import { applyFrameStateFor, frameStateFor } from "./semantic-window.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

const CELL = 10;
const DOCKS_KEY = (group: string) => `yore-docks:${group}`;
const OPEN_KEY = (group: string) => `yore-open:${group}`;
type DockSnapshot = Record<string, { dockTo: string; dockSide: string; dockAlign?: string }>;
function getJson<T>(key: string): T | null {
  try {
    const value = readLocalStorage(key);
    return value == null ? null : (JSON.parse(value) as T);
  } catch {
    return null;
  }
}
function setJson(key: string, value: unknown): void {
  try {
    writeLocalStorage(key, JSON.stringify(value));
  } catch {}
}
function members(group: string): WindowHandle[] {
  return getWindowsInGroup(group, { includeDetached: true });
}
function title(frame: WindowHandle): string {
  return frame.name();
}

export function restoreClusterDocks(group: string | null | undefined): void {
  if (!group) return;
  const saved = getJson<DockSnapshot>(DOCKS_KEY(group));
  if (!saved) return;
  const all = members(group);
  for (const [name, dock] of Object.entries(saved)) {
    const frame = all.find((m) => title(m) === name);
    if (!frame || frame.clusterLead() || !all.some((m) => title(m) === dock.dockTo)) continue;
    frame.setDock(dock.dockTo, dock.dockSide, dock.dockAlign);
  }
}
export function saveClusterOpenState(group: string | null | undefined): void {
  if (!group) return;
  const state: Record<string, 0 | 1> = {};
  for (const frame of members(group))
    if (!frame.clusterLead()) state[title(frame)] = frame.flag("userClosed") ? 1 : 0;
  setJson(OPEN_KEY(group), state);
}
export function restoreClusterOpenState(group: string | null | undefined): void {
  if (!group) return;
  const saved = getJson<Record<string, number>>(OPEN_KEY(group));
  if (!saved) return;
  for (const frame of members(group))
    if (!frame.clusterLead() && saved[title(frame)] != null) {
      const closed = !!saved[title(frame)];
      frame.setFlags({ userClosed: closed });
      applyFrameStateFor(frame, { closed });
    }
}
export function ensureDefaultDocks(group: string): void {
  const all = members(group),
    lead = all.find((m) => m.clusterLead());
  if (!lead) return;
  const missing = all.filter((m) => m !== lead && !m.dockTarget() && !m.flag("detached"));
  missing.sort((a, b) => a.frame().top - b.frame().top);
  let parent = lead;
  for (const frame of missing) {
    frame.setDock(title(parent), "bottom");
    parent = frame;
  }
}
export function isDescendantOf(candidate: WindowHandle, ancestor: WindowHandle): boolean {
  const group = ancestor.group();
  if (!group) return false;
  const wanted = title(ancestor);
  let current: WindowHandle | undefined = candidate;
  const seen = new Set<WindowHandle>();
  while (current && current.dockTarget() && !seen.has(current)) {
    if (current.dockTarget() === wanted) return true;
    seen.add(current);
    current = members(group).find((m) => title(m) === current!.dockTarget());
  }
  return false;
}
export function collectDockSubtree(node: WindowHandle): WindowHandle[] {
  const group = node.group();
  if (!group) return [node];
  const all = members(group),
    out = [node];
  for (let i = 0; i < out.length; i++)
    for (const frame of all)
      if (!out.includes(frame) && !frame.flag("detached") && frame.dockTarget() === title(out[i]))
        out.push(frame);
  return out;
}
export function findDockTarget(
  dragged: WindowHandle,
): { target: WindowHandle; side: string; dist: number } | null {
  const group = dragged.group();
  if (!group) return null;
  const all = members(group).filter((m) => m !== dragged && !m.flag("detached"));
  const d = dragged.frame();
  let best: { target: WindowHandle; side: string; dist: number } | null = null;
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
  for (const frame of members(group))
    if (!frame.clusterLead() && frame.dockTarget())
      snapshot[title(frame)] = {
        dockTo: frame.dockTarget()!,
        dockSide: frame.dockSide() ?? "bottom",
        dockAlign: frame.dockAlign(),
      };
  setJson(DOCKS_KEY(group), snapshot);
}

const size = (frame: WindowHandle) => {
  const f = frame.frame(),
    measured = frame.offsetSize();
  return { w: measured.width || f.width || 0, h: measured.height || f.height || 0 };
};
function placeDocked(child: WindowHandle, parent: WindowHandle): void {
  const p = parent.frame(),
    c = size(child),
    side = child.dockSide() ?? "bottom",
    align = child.dockAlign();
  if (side === "top" || side === "bottom") {
    const left =
      align === "center"
        ? p.left + (p.width - c.w) / 2
        : align === "end"
          ? p.left + p.width - c.w
          : p.left;
    child.setFrame({
      left,
      top: side === "top" ? p.top - c.h : p.top + p.height,
      ...(align === "start" && child.dockFitWidth() ? { width: p.width } : {}),
    });
  } else {
    const top =
      align === "center"
        ? p.top + (p.height - c.h) / 2
        : align === "end"
          ? p.top + p.height - c.h
          : p.top;
    child.setFrame({ top, left: side === "left" ? p.left - c.w : p.left + p.width });
  }
}
function markEdgeCoverage(child: WindowHandle, all: WindowHandle[]): void {
  const side = child.dockSide() ?? "bottom",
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
    if (n === child || frameStateFor(n).minimized) continue;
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
  child.setEdgeCovered(cursor >= end - 2);
}
function fitColumnHeight(child: WindowHandle, all: WindowHandle[]): void {
  if (!child.dockFitHeight()) return;
  const side = child.dockSide();
  if (side !== "left" && side !== "right") return;
  const parent = all.find((frame) => title(frame) === child.dockTarget());
  if (!parent) return;
  const childFrame = child.frame();
  const boundary = side === "right" ? childFrame.left : childFrame.left + size(child).w;
  const column = [parent];
  let current = parent;
  for (;;) {
    const next = all.find(
      (frame) => frame.dockSide() === "bottom" && frame.dockTarget() === title(current),
    );
    if (!next || frameStateFor(next).minimized || frameStateFor(next).closed) break;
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
  child.setFrame({
    height: Math.max(0, Math.round(last.frame().top + size(last).h - childFrame.top)),
  });
}
export function reflowCluster(group: string | null | undefined): void {
  if (!group) return;
  ensureDefaultDocks(group);
  const all = members(group).filter((m) => !m.flag("detached")),
    lead = all.find((m) => m.clusterLead());
  if (!lead) return;
  const placed = new Set([lead]),
    queue = [lead];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const child of all)
      if (!placed.has(child) && child.dockTarget() === title(parent)) {
        placeDocked(child, parent);
        placed.add(child);
        queue.push(child);
      }
  }
  for (const child of all)
    if (child !== lead) {
      fitColumnHeight(child, all);
      markEdgeCoverage(child, all);
    }
}
registerReflowCluster(reflowCluster);

// The windows each in-flight drag is carrying, dragged window first. Read by
// the wobbly decoration (bound after this policy) so the group jiggles as one.
const activeDrags = new WeakMap<WindowHandle, readonly WindowHandle[]>();
registerDragCompanions((frame) => activeDrags.get(frame) ?? [frame]);

export function bindClusterDrag(semanticWindow: Window, frame: WindowHandle): void {
  let starts: Array<{ frame: WindowHandle; left: number; top: number }> | null = null;
  let head: { left: number; top: number } | null = null;
  windowSystem(semanticWindow).onFrameEvent((event) => {
    if (event.type === "drag-start") {
      const group = frame.group();
      if (!group) return;
      ensureDefaultDocks(group);
      const subtree = collectDockSubtree(frame);
      if (!frame.clusterLead())
        for (const m of subtree) if (!m.clusterLead()) m.setFlags({ detached: true });
      head = event.gesture.frame;
      starts = subtree.map((m) => ({ frame: m, left: m.frame().left, top: m.frame().top }));
      activeDrags.set(
        frame,
        starts.map((s) => s.frame),
      );
      for (const s of starts) if (s.frame !== frame) s.frame.setDragVisual("dragging");
    }
    if (event.type === "drag-move" && starts)
      for (const s of starts)
        if (s.frame !== frame)
          s.frame.setFrame({
            left: s.left + event.gesture.delta.x,
            top: s.top + event.gesture.delta.y,
          });
    if (event.type === "drag-end" && starts && head) {
      const captured = starts,
        delta = { x: event.gesture.frame.left - head.left, y: event.gesture.frame.top - head.top };
      starts = null;
      head = null;
      activeDrags.delete(frame);
      for (const s of captured) {
        if (s.frame !== frame) {
          s.frame.setFrame({ left: s.left + delta.x, top: s.top + delta.y });
          s.frame.setDragVisual("settling");
          setTimeout(() => s.frame.clearSettlingVisual(), 200);
        }
      }
      const group = frame.group();
      if (group && frame.flag("detached")) {
        const hit = findDockTarget(frame);
        if (hit) {
          frame.setDock(hit.target.name(), hit.side);
          for (const s of captured) s.frame.setFlags({ detached: false });
          reflowCluster(group);
          saveClusterDocks(group);
        }
      }
      for (const s of captured)
        if (s.frame !== frame) {
          s.frame.setFlags({ snapped: false });
          s.frame.setSnapRegion(null);
          s.frame.emitGeomSettled();
        }
    }
  });
}
