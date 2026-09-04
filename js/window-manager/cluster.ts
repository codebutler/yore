// cluster.js — cross-window dock/cluster layout system (Amp's docked
// subordinate windows: Viz/Playlist/Sequencer hanging off the lead player).
//
// Moved out of js/components/yore-window.js when the shell-migration epic
// (#420) deleted the `<yore-window>` custom element — every window is now a
// renderer-owned `.yore-window` frame, and this
// module's functions operate purely on generic DOM (WINDOW_SEL query +
// dataset attributes + inline styles), so they work unmodified against
// either kind of window element. reflowCluster (window-actions.js, amp's
// onLayout), restoreClusterDocks/restoreClusterOpenState (amp's post-mount
// restore), saveClusterOpenState (window-actions.js's show/hide-group path)
// have lived here since that move.
//
// The drag-time subtree-shifting and re-dock-on-drop helpers
// (collectDockSubtree, isDescendantOf, findDockTarget, saveClusterDocks,
// plus the exported ensureDefaultDocks) were ADDED here later, ported
// verbatim from the classic yore-window.js `_wireDrag` (git rev 74837b40) to
// close a regression: the renderer's drag wiring was deliberately
// non-cluster-aware when it replaced
// yore-window's gesture handling, so dragging a cluster lead left its docked
// subordinates behind until the next reflowCluster. Since #874 W2 the frame
// no longer imports this module at all — it emits drag VALUE events
// (onDragStart/onDragMove/onDragEnd) and `bindClusterDrag` below, bound by
// app-mount at mount time for grouped windows, carries the dock subtree and
// re-runs the classic re-dock-on-drop logic from the policy side. These
// functions already query WINDOW_SEL (not a tag name), so porting them here
// needed no selector rewrite — only the move.

import { CELL } from "../state.ts";
import { storage } from "../app-state.ts";
import { WINDOW_SEL, type WindowEl } from "./window-el.ts";
import { registerReflowCluster } from "./index.ts";
import { WindowHandle, windowHandle } from "../../sdk/platform/window.ts";
// Type-only: the frame widget's drag value-event surface. The runtime
// object arrives as `bindClusterDrag`'s parameter — no runtime sdk/gui edge.
import type { Window } from "../../sdk/gui/toolkit.ts";

// app-state.ts's setJson still carries a mechanically-inferred value union
// from the JSDoc→TS conversion (fixed in its own batch); erase it at this
// import seam — this module stores plain JSON-able snapshot objects.
const setJson = storage.setJson as (key: string, value: unknown) => void;

// Every cluster member query returns window elements, not bare Elements.
function queryMembers(sel: string): WindowEl[] {
  return [...document.querySelectorAll<WindowEl>(sel)];
}

// Per-cluster dock topology persistence. After a drag re-attach we
// snapshot every subordinate's {dockTo, dockSide} keyed by title; on
// app mount the cluster owner calls restoreClusterDocks(group) to
// apply it before layout runs. Entries whose dock-to references a
// missing title are skipped so renames don't orphan windows.
const DOCKS_KEY = (group: string) => `yore-docks:${group}`;
type DockSnapshot = Record<string, { dockTo: string; dockSide: string; dockAlign?: string }>;
function restoreClusterDocks(groupName: string | null | undefined) {
  if (!groupName) return;
  const snapshot = storage.getJson(DOCKS_KEY(groupName), null) as DockSnapshot | null;
  if (!snapshot) return;
  const members = queryMembers(`${WINDOW_SEL}[group="${groupName}"]`);
  const byTitle = new Map(members.map((m) => [m.getAttribute("name"), m]));
  for (const [title, entry] of Object.entries(snapshot)) {
    const el = byTitle.get(title);
    if (!el || el.hasAttribute("group-lead")) continue;
    if (!byTitle.has(entry.dockTo)) continue;
    el.dataset.dockTo = entry.dockTo;
    el.dataset.dockSide = entry.dockSide;
    if (entry.dockAlign) el.dataset.dockAlign = entry.dockAlign;
  }
}

// Per-cluster open/closed persistence: which subordinate panels the
// user has explicitly hidden (via panel × or toggle button). Mirrors
// the dock-topology persistence above. Restore overrides the mount-time
// `userClosed` default so a panel the user opened last session comes
// back open on next launch.
const OPEN_KEY = (group: string) => `yore-open:${group}`;
function saveClusterOpenState(groupName: string | null | undefined) {
  if (!groupName) return;
  const members = queryMembers(`${WINDOW_SEL}[group="${groupName}"]`);
  const snapshot: Record<string, 0 | 1> = {};
  for (const m of members) {
    const title = m.getAttribute("name");
    if (!title || m.hasAttribute("group-lead")) continue;
    snapshot[title] = m.dataset.userClosed ? 1 : 0;
  }
  setJson(OPEN_KEY(groupName), snapshot);
}
function restoreClusterOpenState(groupName: string | null | undefined) {
  if (!groupName) return;
  const snapshot = storage.getJson(OPEN_KEY(groupName), null) as Record<string, number> | null;
  if (!snapshot) return;
  const members = queryMembers(`${WINDOW_SEL}[group="${groupName}"]`);
  const byTitle = new Map(members.map((m) => [m.getAttribute("name"), m]));
  for (const [title, closed] of Object.entries(snapshot)) {
    const el = byTitle.get(title);
    if (!el || el.hasAttribute("group-lead")) continue;
    if (closed) {
      el.dataset.userClosed = "1";
      el.dataset.closed = "1";
    } else {
      delete el.dataset.userClosed;
    }
  }
}

registerReflowCluster(reflowCluster);

// ── Cluster docking ──────────────────────────────────────────────────
// Clusters used to be strict vertical stacks: every subordinate sat
// directly below the previous one and inherited the lead's width. The
// new model is a tree: each subordinate stores a parent member
// (data-dock-to = parent's title) and which edge of that parent it sits
// against (data-dock-side = top|bottom|left|right). The lead is the
// tree root and stays wherever the user dragged it.
//
// Legacy clusters that mount without dock-to/dock-side keep working —
// ensureDefaultDocks fills them in as a bottom-chain (lead → next-by-y
// → next-by-y → …), matching the old reflowAttached behavior. New code
// (e.g. Amp's Playlist dropped to the right of the main window) sets
// dock-side explicitly via the drag re-attach detector.
//
// Cross-axis alignment is controlled by data-dock-align
// (start | center | end), defaulting to 'start' for backward compat.
// With 'start', vertical docks (top/bottom) inherit the parent's
// width so the subtree reads as a single column; horizontal docks
// (left/right) keep their own width and don't inherit height — the
// docked panel just snaps its top edge to the parent. 'center' / 'end'
// keep the docked window's own size and place it along the parent's
// edge; use these when the child is intentionally a different size
// from the parent (e.g. a wide speech bubble above a narrow avatar).

function dockTitle(m: Element) {
  return m.getAttribute("name");
}

// Legacy fallback: any subordinate without dock-to gets one assigned
// as bottom-of-previous (sorted by current y). Idempotent — call as
// often as needed; only fills in the missing fields. Detached members
// are left alone — the user pulled them out of the cluster on purpose
// and we shouldn't auto-tether them on the next layout pass.
//
// Exported so window-surface.ts's drag-start wiring can call it before
// collecting the drag subtree — mirrors yore-window.js's classic
// `_wireDrag`, which called this so dragging the lead of a freshly-mounted
// (not-yet-laid-out) cluster still carries its legacy bottom-chain.
export function ensureDefaultDocks(groupName: string) {
  const all = queryMembers(`${WINDOW_SEL}[group="${groupName}"]`);
  const lead = all.find((m) => m.hasAttribute("group-lead"));
  if (!lead) return;
  const missing = all.filter((m) => m !== lead && !m.dataset.dockTo && !m.dataset.detached);
  if (!missing.length) return;
  missing.sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0));
  let prev = lead;
  for (const m of missing) {
    // Every mounted window carries a `name` attribute (mountWindow requires
    // `title`), so the null branch of getAttribute never happens here.
    m.dataset.dockTo = dockTitle(prev) as string;
    m.dataset.dockSide = "bottom";
    prev = m;
  }
}

// Cycle guard for re-attach: a window can't re-dock onto one of its own
// descendants without creating an infinite layout loop. Ported verbatim
// from yore-window.js@74837b40's `isDescendantOf`.
export function isDescendantOf(candidate: HTMLElement, ancestor: HTMLElement) {
  const group = ancestor.getAttribute("group");
  if (!group) return false;
  const ancestorTitle = dockTitle(ancestor);
  let cur: HTMLElement | null = candidate;
  const seen = new Set<HTMLElement>();
  while (cur && cur.dataset.dockTo && !seen.has(cur)) {
    if (cur.dataset.dockTo === ancestorTitle) return true;
    seen.add(cur);
    cur = document.querySelector<HTMLElement>(
      `${WINDOW_SEL}[group="${group}"][name="${cur.dataset.dockTo}"]`,
    );
  }
  return false;
}

// Subtree walk: node + every cluster member whose dock-to chain
// transitively roots at node. For the lead this returns the whole
// cluster; for a subordinate it's just this member + anything that hangs
// off it. Detached members (pulled out of the cluster by a prior drag)
// are skipped even when their stale dock-to still names a node in the
// walk: they no longer move with their former parent. The seed node is
// always included, so dragging a detached window still moves that
// window. Ported verbatim from yore-window.js@74837b40's
// `collectDockSubtree`.
export function collectDockSubtree(node: WindowEl) {
  const group = node.getAttribute("group");
  if (!group) return [node];
  const all = queryMembers(`${WINDOW_SEL}[group="${group}"]`);
  const out: WindowEl[] = [node];
  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    const curTitle = dockTitle(cur);
    for (const m of all) {
      if (out.includes(m)) continue;
      if (m.dataset.detached) continue;
      if (m.dataset.dockTo === curTitle) out.push(m);
    }
  }
  return out;
}

// Look for an edge of an undocked cluster member that the dropped chain
// head can snap to. Returns { target, side } or null. Side is the side
// of `target` the dropped window is on (so 'right' means dropped sits
// to the right of target). Minimum perpendicular overlap prevents
// barely-touching corners from registering as a dock. Ported verbatim
// from yore-window.js@74837b40's `findDockTarget`.
// Explicit return type: `best` is only ever assigned inside the `tryEdge`
// closure, so TS's control-flow analysis would otherwise infer the return
// as bare `null` (closure assignments aren't tracked) — the pre-W2 caller
// dodged this by declaring its own interface over the lazy import.
export function findDockTarget(
  dragged: HTMLElement,
): { target: HTMLElement; side: string; dist: number } | null {
  const groupName = dragged.getAttribute("group");
  if (!groupName) return null;
  const candidates = queryMembers(`${WINDOW_SEL}[group="${groupName}"]`).filter(
    (c) => c !== dragged && !c.dataset.detached,
  );
  const threshold = CELL * 2;
  const minOverlap = CELL * 3;
  const myL = parseFloat(dragged.style.left) || 0;
  const myT = parseFloat(dragged.style.top) || 0;
  const myR = myL + dragged.offsetWidth;
  const myB = myT + dragged.offsetHeight;
  let best: { target: HTMLElement; side: string; dist: number } | null = null;
  for (const c of candidates) {
    if (isDescendantOf(c, dragged)) continue;
    const cL = parseFloat(c.style.left) || 0;
    const cT = parseFloat(c.style.top) || 0;
    const cR = cL + c.offsetWidth;
    const cB = cT + c.offsetHeight;
    const hOverlap = Math.min(myR, cR) - Math.max(myL, cL);
    const vOverlap = Math.min(myB, cB) - Math.max(myT, cT);
    const tryEdge = (cond: boolean, distance: number, side: string) => {
      if (!cond) return;
      if (!best || distance < best.dist) best = { target: c, side, dist: distance };
    };
    tryEdge(
      hOverlap >= minOverlap && Math.abs(myT - cB) <= threshold,
      Math.abs(myT - cB),
      "bottom",
    );
    tryEdge(hOverlap >= minOverlap && Math.abs(myB - cT) <= threshold, Math.abs(myB - cT), "top");
    tryEdge(vOverlap >= minOverlap && Math.abs(myL - cR) <= threshold, Math.abs(myL - cR), "right");
    tryEdge(vOverlap >= minOverlap && Math.abs(myR - cL) <= threshold, Math.abs(myR - cL), "left");
  }
  return best;
}

// Per-cluster dock topology persistence. After a drag re-attach we
// snapshot every subordinate's {dockTo, dockSide} keyed by title; on
// app mount the cluster owner calls restoreClusterDocks(group) to apply
// it before layout runs (restoreClusterDocks above reads the same
// DOCKS_KEY). Ported verbatim from yore-window.js@74837b40's
// `saveClusterDocks`.
export function saveClusterDocks(groupName: string) {
  if (!groupName) return;
  const members = queryMembers(`${WINDOW_SEL}[group="${groupName}"]`);
  const snapshot: DockSnapshot = {};
  for (const m of members) {
    const title = m.getAttribute("name");
    if (!title) continue;
    if (m.hasAttribute("group-lead")) continue;
    if (!m.dataset.dockTo) continue;
    snapshot[title] = {
      dockTo: m.dataset.dockTo,
      dockSide: m.dataset.dockSide || "bottom",
      dockAlign: m.dataset.dockAlign || "start",
    };
  }
  setJson(DOCKS_KEY(groupName), snapshot);
}

// ── Drag-carry binding (#627 / #874 W2) ──────────────────────────────
// Mirrors the frame's settle timing (window-surface.ts's SETTLE_MS).
const SETTLE_MS = 200;

/**
 * Bind the cluster drag policy onto a grouped window's drag value events —
 * the frame reports the gesture; this module moves the docked siblings.
 * Called by app-mount's `doMountWindow` for windows mounted with a `group`.
 *
 * Classic parity (yore-window.js@74837b40's `_wireDrag`, formerly inlined in
 * window-surface.ts): a drag carries the whole dock subtree live — the
 * lead's subtree is the whole cluster, a subordinate's subtree is itself +
 * its own docked descendants — and a subordinate's subtree is marked
 * `data-detached` for the duration so `reflowCluster` ignores it mid-drag.
 * On drop, a detached subtree head that's now flush against another
 * (non-descendant) cluster member's edge re-docks there (`findDockTarget` +
 * `saveClusterDocks` + `reflowCluster`); otherwise it stays a free-floating
 * detached window. Members are carried by the APPLIED head delta the event
 * reports (post-clamp, and at drag end post-release-snap), so "clamping the
 * lead clamps the whole cluster" and the release snap carries too.
 */
function collectDockHandles(frame: WindowHandle): WindowHandle[] {
  return collectDockSubtree(frame.node() as WindowEl).map((member) => windowHandle(member));
}

function findDockHandle(
  frame: WindowHandle,
): { target: WindowHandle; side: string; dist: number } | null {
  const hit = findDockTarget(frame.node());
  return hit ? { ...hit, target: windowHandle(hit.target) } : null;
}

export function bindClusterDrag(window: Window, frame: WindowHandle): void {
  let headStart: { left: number; top: number } | null = null;
  let starts: Array<{ frame: WindowHandle; left: number; top: number }> | null = null;

  const onDragStart = (g: { frame: { left: number; top: number } }) => {
    headStart = null;
    starts = null;
    const group = frame.group();
    if (!group) return;
    ensureDefaultDocks(group);
    const subtree = collectDockHandles(frame);
    // A subordinate drag detaches its whole subtree from the cluster
    // immediately — the lead never detaches (it has no dock-to to detach
    // from; it's the tree root).
    if (!frame.clusterLead()) {
      for (const m of subtree) {
        if (!m.clusterLead()) m.setFlags({ detached: true });
      }
    }
    headStart = { left: g.frame.left, top: g.frame.top };
    starts = subtree.map((m) => {
      const p = m.frame();
      return { frame: m, left: p.left, top: p.top };
    });
    for (const s of starts) {
      if (s.frame === frame) continue;
      s.frame.setDragVisual("dragging");
    }
  };

  const onDragMove = (g: { delta: { x: number; y: number } }) => {
    if (!starts) return;
    for (const s of starts) {
      if (s.frame === frame) continue;
      s.frame.setFrame({ left: s.left + g.delta.x, top: s.top + g.delta.y });
    }
  };

  const onDragEnd = (g: { frame: { left: number; top: number } }) => {
    if (!starts || !headStart) return;
    const captured = starts;
    const dLeft = g.frame.left - headStart.left;
    const dTop = g.frame.top - headStart.top;
    starts = null;
    headStart = null;
    for (const s of captured) {
      if (s.frame === frame) continue;
      // Final absolute placement = start + the head's full applied delta
      // (includes the release snap, so the docked topology stays flush).
      s.frame.setFrame({ left: s.left + dLeft, top: s.top + dTop });
      s.frame.setDragVisual("settling");
      setTimeout(() => s.frame.clearSettlingVisual(), SETTLE_MS);
    }
    // Re-attach: ask the dock-finder which existing cluster member edge the
    // dropped head landed flush against. On a hit, dock the head only — its
    // descendants keep pointing at it, so the whole subtree slots back in
    // on the next reflowCluster.
    const group = frame.group();
    if (frame.flag("detached") && group) {
      const hit = findDockHandle(frame);
      if (hit) {
        frame.setDock(hit.target.name(), hit.side);
        for (const s of captured) s.frame.setFlags({ detached: false });
        reflowCluster(group);
        saveClusterDocks(group);
      }
    }
    for (const s of captured) {
      if (s.frame === frame) continue;
      s.frame.setFlags({ snapped: false });
      s.frame.setSnapRegion(null);
      s.frame.emitGeomSettled();
    }
  };

  window.onFrameEvent((event) => {
    if (event.type === "drag-start") onDragStart(event.gesture);
    if (event.type === "drag-move") onDragMove(event.gesture);
    if (event.type === "drag-end") onDragEnd(event.gesture);
  });
}

// Read measured size, falling back to inline style when the element is
// display:none (e.g. a minimized cluster being laid out before its
// first reveal — offsetWidth/Height are 0 in that state, which would
// collapse the dock topology onto the lead).
function dockSize(el: HTMLElement) {
  return {
    w: el.offsetWidth || parseFloat(el.style.width) || 0,
    h: el.offsetHeight || parseFloat(el.style.height) || 0,
  };
}

// data-dock-align controls cross-axis placement against the parent edge.
// For top/bottom docking, cross-axis is X; for left/right, it's Y.
//
//   'start'  (default) — align the leading edges (left for top/bottom,
//                        top for left/right) AND, for top/bottom docks,
//                        inherit the parent's width so a column-stack
//                        reads as one continuous strip. This preserves
//                        the legacy behavior every existing cluster
//                        (Amp's Viz-below-Amp, etc.) was built on.
//   'center' — center the child along the parent's cross-axis edge.
//              Child keeps its own size; no inheritance. Used when the
//              child is intentionally narrower or wider than the parent
//              (e.g. Butler's speech bubble above its character sprite).
//   'end'    — align trailing edges (right for top/bottom, bottom for
//              left/right). Child keeps its own size.
function placeDocked(child: HTMLElement, parent: HTMLElement) {
  const pL = parseFloat(parent.style.left) || 0;
  const pT = parseFloat(parent.style.top) || 0;
  const p = dockSize(parent);
  const c = dockSize(child);
  const side = child.dataset.dockSide || "bottom";
  const align = child.dataset.dockAlign || "start";
  if (side === "top" || side === "bottom") {
    if (align === "start") {
      child.style.left = pL + "px";
      // Width inheritance is opt-out: a start-aligned child normally
      // matches the parent's width so the stack reads as one column, but
      // a child marked dock-fit-width="false" (e.g. Amp's horizontally
      // resizable Sequencer) keeps its own user-set width while still
      // snapping its left edge to the column.
      if (child.getAttribute("dock-fit-width") !== "false") child.style.width = p.w + "px";
    } else if (align === "center") {
      child.style.left = pL + (p.w - c.w) / 2 + "px";
    } else {
      child.style.left = pL + p.w - c.w + "px";
    }
    child.style.top = (side === "top" ? pT - c.h : pT + p.h) + "px";
  } else {
    if (align === "start") {
      child.style.top = pT + "px";
    } else if (align === "center") {
      child.style.top = pT + (p.h - c.h) / 2 + "px";
    } else {
      child.style.top = pT + p.h - c.h + "px";
    }
    child.style.left = (side === "left" ? pL - c.w : pL + p.w) + "px";
  }
}

// The shared-edge border is hidden (CSS, keyed off data-edge-covered) only
// when a neighbour window's facing border fully spans the child's docked
// edge — otherwise the uncovered stretch would have no border at all and
// the window reads as open on that side. Coverage is a UNION over all
// cluster members, not just the dock parent: a tall right-docked Playlist
// has its left edge covered by the Amp + Viz column stacked together, even
// though neither alone spans it. A child wider than its parent (the
// horizontally-resized Sequencer) is only partly covered, so it keeps its
// full box. Run as a second pass once every member has been placed.
function markEdgeCoverage(child: HTMLElement, members: HTMLElement[]) {
  const side = child.dataset.dockSide || "bottom";
  const cL = parseFloat(child.style.left) || 0;
  const cT = parseFloat(child.style.top) || 0;
  const c = dockSize(child);
  const EPS = 2;
  // The shared edge is a line segment; `edge` is its perpendicular
  // coordinate, [segStart, segEnd] its extent. A neighbour covers part of
  // it when its facing border sits on `edge` and its span overlaps.
  const horiz = side === "top" || side === "bottom";
  const segStart = horiz ? cL : cT;
  const segEnd = horiz ? cL + c.w : cT + c.h;
  const edge =
    side === "bottom" ? cT : side === "top" ? cT + c.h : side === "right" ? cL : cL + c.w;
  const intervals: Array<[number, number]> = [];
  for (const n of members) {
    if (n === child || n.classList.contains("minimized")) continue;
    const nL = parseFloat(n.style.left) || 0;
    const nT = parseFloat(n.style.top) || 0;
    const ns = dockSize(n);
    // Facing border of the neighbour + its span along the edge axis.
    const nEdge =
      side === "bottom" ? nT + ns.h : side === "top" ? nT : side === "right" ? nL + ns.w : nL;
    const a = horiz ? nL : nT;
    const b = horiz ? nL + ns.w : nT + ns.h;
    if (Math.abs(nEdge - edge) > EPS) continue;
    const s = Math.max(segStart, a);
    const e = Math.min(segEnd, b);
    if (e > s) intervals.push([s, e]);
  }
  intervals.sort((x, y) => x[0] - y[0]);
  let cursor = segStart;
  for (const [s, e] of intervals) {
    if (s > cursor + EPS) break; // gap before this interval — edge not fully covered
    if (e > cursor) cursor = e;
  }
  if (cursor >= segEnd - EPS) child.dataset.edgeCovered = "1";
  else delete child.dataset.edgeCovered;
}

// A left/right-docked panel that opts in via `dock-fit-height` pins its
// BOTTOM to the bottom of the adjacent column — its dock parent plus the
// parent's bottom-dock chain — so collapsing or resizing a column member
// resizes the panel in lockstep (Amp's Playlist tracks the Amp+Viz column).
// The walk stops at the first chain member that UNDERLAPS the panel (extends
// past the panel's near edge, e.g. the wider Sequencer that sits below the
// column), leaving the panel's bottom above it. Hidden members end the
// column too. Mirrors how a start-aligned bottom dock inherits its parent's
// width — the cross-axis equivalent for a side dock.
// The ordered column a dock-fit-height panel's bottom tracks: its dock
// parent plus the parent's contiguous bottom-dock chain, stopping above the
// first member that UNDERLAPS the panel (crosses its near edge, like the
// wider Sequencer) or is hidden. Empty when the child doesn't opt in or
// isn't side-docked.
function columnMembersFor(child: WindowEl, members: WindowEl[]) {
  if (child.getAttribute("dock-fit-height") == null) return [];
  const side = child.dataset.dockSide;
  if (side !== "left" && side !== "right") return [];
  const parent = members.find((m) => dockTitle(m) === child.dataset.dockTo);
  if (!parent) return [];
  const cL = parseFloat(child.style.left) || 0;
  // `boundary` is the panel's near edge (left of a right-dock, right of a
  // left-dock); a chain member underlaps when it crosses it toward the panel.
  const boundary = side === "right" ? cL : cL + dockSize(child).w;
  const col = [parent];
  let node = parent;
  for (;;) {
    const next = members.find(
      (m) => m.dataset.dockSide === "bottom" && m.dataset.dockTo === dockTitle(node),
    );
    if (!next || next.classList.contains("minimized") || next.dataset.closed) break;
    const nL = parseFloat(next.style.left) || 0;
    const nR = nL + dockSize(next).w;
    const underlaps = side === "right" ? nR > boundary + 2 : nL < boundary - 2;
    if (underlaps) break;
    col.push(next);
    node = next;
  }
  return col;
}

function fitColumnHeight(child: WindowEl, members: WindowEl[]) {
  const col = columnMembersFor(child, members);
  if (!col.length) return;
  const last = col[col.length - 1];
  const bottom = (parseFloat(last.style.top) || 0) + dockSize(last).h;
  const cT = parseFloat(child.style.top) || 0;
  child.style.height = Math.max(0, Math.round(bottom - cT)) + "px";
}

// BFS the dock tree from the lead and re-place every member relative
// to its parent. Detached members (currently being dragged) are skipped
// so the in-flight subtree doesn't get yanked underneath the pointer.
export function reflowCluster(groupName: string | null | undefined) {
  if (!groupName) return;
  ensureDefaultDocks(groupName);
  const members = queryMembers(`${WINDOW_SEL}[group="${groupName}"]:not([data-detached])`);
  if (!members.length) return;
  const lead = members.find((m) => m.hasAttribute("group-lead"));
  if (!lead) return;
  const placed = new Set([lead]);
  const queue = [lead];
  for (let parent = queue.shift(); parent; parent = queue.shift()) {
    const parentTitle = dockTitle(parent);
    for (const m of members) {
      if (placed.has(m)) continue;
      if (m.dataset.dockTo !== parentTitle) continue;
      placeDocked(m, parent);
      placed.add(m);
      queue.push(m);
    }
  }
  // Second pass: now that every member sits at its final position, decide
  // which shared edges are fully covered by a neighbour (so the border can
  // collapse) vs. left exposed (so it must stay drawn).
  for (const m of members) {
    if (m === lead) continue;
    // Pin column-tracking panels before measuring coverage, so the edge
    // coverage uses the panel's final (column-matched) height.
    fitColumnHeight(m, members);
    markEdgeCoverage(m, members);
  }
}

export { restoreClusterDocks, saveClusterOpenState, restoreClusterOpenState };
