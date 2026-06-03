// Cluster docking + per-cluster persistence (dock topology + open/closed
// state). Lifted out of cb-window.js when the cb-window custom element
// was reduced to a passive Inert marker — these standalone functions are
// imported by window-actions.js / app-mount.js / the Window widget and
// must stay reachable without dragging in the chrome-stamping machinery.
//
// Cluster contract: members share a `group` attribute on cb-window; the
// lead carries `group-lead`. Subordinates dock to a parent via
// `data-dock-to` + `data-dock-side` (top|bottom|left|right) and an
// optional `data-dock-align` (start|center|end). Detached members
// (currently being dragged) are skipped by reflow.

import { CELL } from "./state.js";
import { storage } from "./app-state.js";
// Bridge: this v1 cluster helper drives the v2 host-realm window manager, which
// lives in the v2 tree (js/runtime/chrome-host) — so this lone import is absolute
// into /js/, while the rest of this file stays relative within legacy/.
import { registerReflowCluster } from "/js/runtime/chrome-host/window-manager/index.ts";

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

export function dockTitle(m) {
  return m.getAttribute("name");
}

// Cycle guard for re-attach: a window can't re-dock onto one of its own
// descendants without creating an infinite layout loop.
export function isDescendantOf(candidate, ancestor) {
  const group = ancestor.getAttribute("group");
  if (!group) return false;
  const ancestorTitle = dockTitle(ancestor);
  let cur = /** @type {HTMLElement | null} */ (candidate);
  const seen = new Set();
  while (cur && cur.dataset.dockTo && !seen.has(cur)) {
    if (cur.dataset.dockTo === ancestorTitle) return true;
    seen.add(cur);
    cur = /** @type {HTMLElement | null} */ (
      document.querySelector(`cb-window[group="${group}"][name="${cur.dataset.dockTo}"]`)
    );
  }
  return false;
}

// Subtree walk: node + every cluster member whose dock-to chain
// transitively roots at node. Replaces collectDragChain — for the lead
// this returns the whole cluster, for a non-lead member it returns the
// member + anything that hangs off it.
export function collectDockSubtree(node) {
  const group = node.getAttribute("group");
  if (!group) return [node];
  const all = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`cb-window[group="${group}"]`),
  ]);
  const out = [node];
  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    const curTitle = dockTitle(cur);
    for (const m of all) {
      if (out.includes(m)) continue;
      if (m.dataset.dockTo === curTitle) out.push(m);
    }
  }
  return out;
}

// Legacy fallback: any subordinate without dock-to gets one assigned
// as bottom-of-previous (sorted by current y). Idempotent — call as
// often as needed; only fills in the missing fields. Detached members
// are left alone — the user pulled them out of the cluster on purpose
// and we shouldn't auto-tether them on the next layout pass.
export function ensureDefaultDocks(groupName) {
  const all = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`cb-window[group="${groupName}"]`),
  ]);
  const lead = all.find((m) => m.hasAttribute("group-lead"));
  if (!lead) return;
  const missing = all.filter((m) => m !== lead && !m.dataset.dockTo && !m.dataset.detached);
  if (!missing.length) return;
  missing.sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0));
  let prev = lead;
  for (const m of missing) {
    m.dataset.dockTo = dockTitle(prev);
    m.dataset.dockSide = "bottom";
    prev = m;
  }
}

// Read measured size, falling back to inline style when the element is
// display:none (e.g. a minimized cluster being laid out before its
// first reveal — offsetWidth/Height are 0 in that state, which would
// collapse the dock topology onto the lead).
function dockSize(el) {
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
function placeDocked(child, parent) {
  const pL = parseFloat(parent.style.left) || 0;
  const pT = parseFloat(parent.style.top) || 0;
  const p = dockSize(parent);
  const c = dockSize(child);
  const side = child.dataset.dockSide || "bottom";
  const align = child.dataset.dockAlign || "start";
  if (side === "top" || side === "bottom") {
    if (align === "start") {
      child.style.left = pL + "px";
      child.style.width = p.w + "px";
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

// BFS the dock tree from the lead and re-place every member relative
// to its parent. Detached members (currently being dragged) are skipped
// so the in-flight subtree doesn't get yanked underneath the pointer.
export function reflowCluster(groupName) {
  if (!groupName) return;
  ensureDefaultDocks(groupName);
  const members = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`cb-window[group="${groupName}"]:not([data-detached])`),
  ]);
  if (!members.length) return;
  const lead = members.find((m) => m.hasAttribute("group-lead"));
  if (!lead) return;
  const placed = new Set([lead]);
  const queue = [lead];
  while (queue.length) {
    const parent = queue.shift();
    const parentTitle = dockTitle(parent);
    for (const m of members) {
      if (placed.has(m)) continue;
      if (m.dataset.dockTo !== parentTitle) continue;
      placeDocked(m, parent);
      placed.add(m);
      queue.push(m);
    }
  }
}

registerReflowCluster(reflowCluster);

// Look for an edge of an undocked cluster member that the dropped chain
// head can snap to. Returns { target, side } or null. Side is the side
// of `target` the dropped window is on (so 'right' means dropped sits
// to the right of target). Minimum perpendicular overlap prevents
// barely-touching corners from registering as a dock.
export function findDockTarget(dragged) {
  const groupName = dragged.getAttribute("group");
  if (!groupName) return null;
  const candidates = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`cb-window[group="${groupName}"]`),
  ]).filter((c) => c !== dragged && !c.dataset.detached);
  const threshold = CELL * 2;
  const minOverlap = CELL * 3;
  const myL = parseFloat(dragged.style.left) || 0;
  const myT = parseFloat(dragged.style.top) || 0;
  const myR = myL + dragged.offsetWidth;
  const myB = myT + dragged.offsetHeight;
  let best = null;
  for (const c of candidates) {
    if (isDescendantOf(c, dragged)) continue;
    const cL = parseFloat(c.style.left) || 0;
    const cT = parseFloat(c.style.top) || 0;
    const cR = cL + c.offsetWidth;
    const cB = cT + c.offsetHeight;
    const hOverlap = Math.min(myR, cR) - Math.max(myL, cL);
    const vOverlap = Math.min(myB, cB) - Math.max(myT, cT);
    const tryEdge = (cond, distance, side) => {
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

// ── Per-cluster dock topology persistence ───────────────────────────
// After a drag re-attach we snapshot every subordinate's
// {dockTo, dockSide, dockAlign} keyed by title; on app mount the cluster
// owner calls restoreClusterDocks(group) to apply it before layout runs.
// Entries whose dock-to references a missing title are skipped so
// renames don't orphan windows.

const DOCKS_KEY = (group) => `cb-docks:${group}`;

export function saveClusterDocks(groupName) {
  if (!groupName) return;
  const members = /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll(`cb-window[group="${groupName}"]`)
  );
  const snapshot = {};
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
  storage.setJson(DOCKS_KEY(groupName), snapshot);
}

export function restoreClusterDocks(groupName) {
  if (!groupName) return;
  const snapshot = storage.getJson(DOCKS_KEY(groupName), null);
  if (!snapshot) return;
  const members = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`cb-window[group="${groupName}"]`),
  ]);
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

// ── Per-cluster open/closed persistence ──────────────────────────────
// Which subordinate panels the user has explicitly hidden (via panel X
// or toggle button). Mirrors the dock-topology persistence above.
// Restore overrides the mount-time `userClosed` default so a panel the
// user opened last session comes back open on next launch.

const OPEN_KEY = (group) => `cb-open:${group}`;

export function saveClusterOpenState(groupName) {
  if (!groupName) return;
  const members = /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll(`cb-window[group="${groupName}"]`)
  );
  const snapshot = {};
  for (const m of members) {
    const title = m.getAttribute("name");
    if (!title || m.hasAttribute("group-lead")) continue;
    snapshot[title] = m.dataset.userClosed ? 1 : 0;
  }
  storage.setJson(OPEN_KEY(groupName), snapshot);
}

export function restoreClusterOpenState(groupName) {
  if (!groupName) return;
  const snapshot = storage.getJson(OPEN_KEY(groupName), null);
  if (!snapshot) return;
  const members = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`cb-window[group="${groupName}"]`),
  ]);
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
