// <cb-window name="…" label="…" task-label="…" min-id="…" minimized no-resize label-suffix="…"
//            aspect-body="W/H">
//
// `name` is the window's identity attribute — unique per app, used by
// querySelector lookups across window-manager, taskbar, and apps.
// Stored as `name` (not `title`) because HTML's title attribute renders
// as a native browser tooltip on every descendant.
//
// `label` overrides the titlebar AND taskbar text (use it for per-instance
// rename: Filer folders, Notes docs). `task-label` overrides ONLY the
// taskbar button / mobile switcher — used when the titlebar should stay
// stable (e.g. "Amp") while the taskbar shows live state (now-playing track).
//
// Stamps its own <cb-titlebar> (with <cb-close>, .cb-title text + optional
// .cb-title-suffix, <cb-collapse>), wraps the author-supplied children in
// <cb-body>, and (unless no-resize) appends a <cb-resize> handle. Owns the
// per-window DOM gestures: drag, resize, activation click, collapse.
//
// Cross-window concerns — focus stack, z-index assignment, viewport clamp,
// key-handler-stack bridge — all live in js/window-manager. cb-window
// delegates to those; it just stamps DOM and forwards mouse gestures.

import { CELL, setResizingWindow } from "../state.js";
import {
  bringToFront,
  clampToViewport,
  focusPrevious,
  nextAlwaysOnTopZ,
  nextStickyZ,
  nextWindowZ,
  notifyWindowDeactivated,
  registerReflowCluster,
  registerWindow,
  removeFromActiveStack,
  syncWindowKeyHandler,
  unregisterWindow,
} from "../window-manager/index.js";
import { closeWindow, minimizeWindow, snapWindow, toggleMaximize } from "../window-actions.js";
import { openMenu } from "../menu.js";
import { storage } from "../app-state.js";
import { isMobile } from "../mobile.js";
import { WINDOW_SEL } from "../window-manager/window-el.js";

const SETTLE_MS = 200;

// Measure the smallest size the window can take without clipping its
// content. Used by the resize handler when a window declares
// min-width="content" or min-height="content" instead of a pixel value.
// Briefly swaps the window + body to `width/height: min-content` so the
// browser resolves the natural minimum, then restores. The measurement
// is synchronous (no layout flush between read and restore) so it never
// paints the intermediate state.
function measureContentMin(win, body, _titlebar) {
  if (!body) return { w: 220, h: 60 };
  const prev = {
    bodyW: body.style.width,
    bodyH: body.style.height,
    winW: win.style.width,
    winH: win.style.height,
  };
  body.style.width = "min-content";
  body.style.height = "min-content";
  win.style.width = "min-content";
  win.style.height = "min-content";
  const w = win.offsetWidth;
  const h = win.offsetHeight;
  body.style.width = prev.bodyW;
  body.style.height = prev.bodyH;
  win.style.width = prev.winW;
  win.style.height = prev.winH;
  return { w, h };
}

// Public re-exports kept for back-compat with current import sites
// (dock.js, windows.js, etc.). New code should import from window-manager
// directly.
export {
  bringToFront as activateWindow,
  focusPrevious,
  notifyWindowDeactivated,
  removeFromActiveStack,
};
// Allow other modules (e.g. window-actions' show/hide helpers) to
// re-apply the cluster layout when a docked subordinate becomes
// visible again, so a re-reveal doesn't show it at a stale position.
export { reflowCluster, restoreClusterDocks, saveClusterOpenState, restoreClusterOpenState };

// Per-cluster dock topology persistence. After a drag re-attach we
// snapshot every subordinate's {dockTo, dockSide} keyed by title; on
// app mount the cluster owner calls restoreClusterDocks(group) to
// apply it before layout runs. Entries whose dock-to references a
// missing title are skipped so renames don't orphan windows.
const DOCKS_KEY = (group) => `cb-docks:${group}`;
function saveClusterDocks(groupName) {
  if (!groupName) return;
  const members = /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`)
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
function restoreClusterDocks(groupName) {
  if (!groupName) return;
  const snapshot = storage.getJson(DOCKS_KEY(groupName), null);
  if (!snapshot) return;
  const members = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`),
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

// Per-cluster open/closed persistence: which subordinate panels the
// user has explicitly hidden (via panel × or toggle button). Mirrors
// the dock-topology persistence above. Restore overrides the mount-time
// `userClosed` default so a panel the user opened last session comes
// back open on next launch.
const OPEN_KEY = (group) => `cb-open:${group}`;
function saveClusterOpenState(groupName) {
  if (!groupName) return;
  const members = /** @type {NodeListOf<HTMLElement>} */ (
    document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`)
  );
  const snapshot = {};
  for (const m of members) {
    const title = m.getAttribute("name");
    if (!title || m.hasAttribute("group-lead")) continue;
    snapshot[title] = m.dataset.userClosed ? 1 : 0;
  }
  storage.setJson(OPEN_KEY(groupName), snapshot);
}
function restoreClusterOpenState(groupName) {
  if (!groupName) return;
  const snapshot = storage.getJson(OPEN_KEY(groupName), null);
  if (!snapshot) return;
  const members = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`),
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

function dockTitle(m) {
  return m.getAttribute("name");
}

// Cycle guard for re-attach: a window can't re-dock onto one of its own
// descendants without creating an infinite layout loop.
function isDescendantOf(candidate, ancestor) {
  const group = ancestor.getAttribute("group");
  if (!group) return false;
  const ancestorTitle = dockTitle(ancestor);
  let cur = /** @type {HTMLElement | null} */ (candidate);
  const seen = new Set();
  while (cur && cur.dataset.dockTo && !seen.has(cur)) {
    if (cur.dataset.dockTo === ancestorTitle) return true;
    seen.add(cur);
    cur = /** @type {HTMLElement | null} */ (
      document.querySelector(`${WINDOW_SEL}[group="${group}"][name="${cur.dataset.dockTo}"]`)
    );
  }
  return false;
}

// Subtree walk: node + every cluster member whose dock-to chain
// transitively roots at node. Replaces collectDragChain — for the lead
// this returns the whole cluster, for a subordinate it's just this
// member + anything that hangs off it.
//
// Detached members (pulled out of the cluster by a prior drag) are
// skipped even when their stale dock-to still names a node in the walk:
// they no longer move with their former parent. The seed node is always
// included, so dragging a detached window still moves that window.
function collectDockSubtree(node) {
  const group = node.getAttribute("group");
  if (!group) return [node];
  const all = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`${WINDOW_SEL}[group="${group}"]`),
  ]);
  const out = [node];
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

// Legacy fallback: any subordinate without dock-to gets one assigned
// as bottom-of-previous (sorted by current y). Idempotent — call as
// often as needed; only fills in the missing fields. Detached members
// are left alone — the user pulled them out of the cluster on purpose
// and we shouldn't auto-tether them on the next layout pass.
function ensureDefaultDocks(groupName) {
  const all = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`),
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
function markEdgeCoverage(child, members) {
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
  const intervals = [];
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
function columnMembersFor(child, members) {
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

function fitColumnHeight(child, members) {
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
function reflowCluster(groupName) {
  if (!groupName) return;
  ensureDefaultDocks(groupName);
  const members = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]:not([data-detached])`),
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

// Look for an edge of an undocked cluster member that the dropped chain
// head can snap to. Returns { target, side } or null. Side is the side
// of `target` the dropped window is on (so 'right' means dropped sits
// to the right of target). Minimum perpendicular overlap prevents
// barely-touching corners from registering as a dock.
function findDockTarget(dragged) {
  const groupName = dragged.getAttribute("group");
  if (!groupName) return null;
  const candidates = /** @type {HTMLElement[]} */ ([
    ...document.querySelectorAll(`${WINDOW_SEL}[group="${groupName}"]`),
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

class CbWindow extends HTMLElement {
  // Apps declare their keyboard handler once and forget about it. The
  // window auto-pushes the handler onto the broker stack when it becomes
  // active and pops it when another window takes focus or this one is
  // minimized — apps never have to check "am I active / visible?" again.
  //
  // The handler signature is the same as a broker handler:
  //   (e: KeyboardEvent) => boolean   — return true to consume.
  setKeyHandler(fn) {
    this._keyHandler = fn;
    syncWindowKeyHandler(this);
  }

  // The shadow root on cb-body where the app's content lives, sealed off
  // from the page. Apps capture it in their setup callback —
  // `setup(win, root)` — and use `root.querySelector(...)` rather than
  // reaching through the window element. Falls back to the window itself
  // before connect (so early access never throws).
  get $root() {
    return this._contentRoot || this;
  }

  // Retitle a live window. The titlebar label is stamped from the `label`
  // attribute only at build time, so a plain setAttribute doesn't reflow
  // the rendered text — this updates both. Replaces the old pattern of
  // apps reaching into `.cb-title-label.firstChild.nodeValue` by hand
  // (rename, peer-title, now-playing, etc.). Preserves any .cb-title-suffix.
  setTitle(label) {
    const text = label == null ? "" : String(label);
    this.setAttribute("label", text);
    const labelEl = this.querySelector("cb-titlebar .cb-title-label");
    if (!labelEl) return;
    const first = labelEl.firstChild;
    if (first && first.nodeType === Node.TEXT_NODE) {
      first.nodeValue = text;
    } else {
      labelEl.insertBefore(document.createTextNode(text), labelEl.firstChild);
    }
  }

  // Size the window so its body's CONTENT box is exactly w×h: the chrome
  // (titlebar, borders, body padding) is measured from the live layout and added
  // on top. The window component owns its own chrome, so callers say how big the
  // CONTENT should be and let the window do the conversion — the same chrome math
  // the resize handler uses for aspect-body windows, exposed as an API. Used to
  // frame fixed-size embedded content (a guest Wayland surface) at its natural
  // pixel size without the caller reverse-engineering titlebar/border sizes.
  setBodySize(w, h) {
    if (!(w > 0) || !(h > 0)) return;
    const body = this.querySelector("cb-body");
    if (!body) return;
    // Self-correcting: the chrome between the window outer and the body's content
    // box isn't a fixed constant (a scrollbar appearing/disappearing shifts it),
    // so measure the SETTLED layout and adjust the outer size by exactly the
    // residual. Window-outer ↔ body-content is 1:1, so this converges in a couple
    // of passes; reading offsetWidth/clientWidth each pass forces the reflow.
    for (let pass = 0; pass < 4; pass++) {
      const cs = getComputedStyle(body);
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
      const dw = w - (body.clientWidth - padX);
      const dh = h - (body.clientHeight - padY);
      if (Math.abs(dw) < 0.5 && Math.abs(dh) < 0.5) break;
      this.style.width = Math.round(this.offsetWidth + dw) + "px";
      this.style.height = Math.round(this.offsetHeight + dh) + "px";
    }
  }

  connectedCallback() {
    if (this._built) {
      registerWindow(this);
      return;
    }
    this._built = true;

    // CSS uppercases .cb-title for the OS-9 chrome look — we store the
    // string in natural case so the underlying state isn't shouted.
    const label = this.getAttribute("label") || this.getAttribute("name") || "";
    const labelSuffix = this.getAttribute("label-suffix") || "";

    this.classList.add("fade-in", "grid-highlight");
    // Assign an initial z-index so newly-mounted windows sit above the
    // desktop layer (z-desktop) without waiting for a click/bringToFront.
    // Eager apps mount before any user interaction; without this they
    // render below desktop icons until first activation. Sticky windows
    // mount into their own lower z-band so the first bringToFront call
    // (which branches on the `sticky` attribute) doesn't drop them
    // BELOW peers still sitting at their window-band init values.
    if (!this.style.zIndex) {
      this.style.zIndex = String(
        this.hasAttribute("sticky")
          ? nextStickyZ()
          : this.hasAttribute("always-on-top")
            ? nextAlwaysOnTopZ()
            : nextWindowZ(),
      );
    }
    if (this.hasAttribute("minimized")) {
      this.classList.add("minimized");
      const minId = this.getAttribute("min-id");
      if (minId) this.dataset.minId = minId;
    }

    // Capture author-supplied children before we replace them.
    const bodyChildren = [...this.childNodes];
    while (this.firstChild) this.removeChild(this.firstChild);

    // Titlebar -----------------------------------------------------------
    // Left cluster: [× close] [_ minimize] [□ maximize]. Each honors an
    // opt-out attribute (no-close / no-minimize / no-maximize) so apps
    // with fixed layouts can suppress buttons that don't make sense.
    //
    // `no-titlebar` suppresses the whole bar — the app supplies its own
    // chrome (e.g. Stickies). Drag is then wired on the cb-window itself
    // so the user can grab the window from any non-interactive surface.
    const wantTitlebar = !this.hasAttribute("no-titlebar");
    let titlebar = null;
    if (wantTitlebar) {
      titlebar = document.createElement("cb-titlebar");
      if (!this.hasAttribute("no-close")) titlebar.appendChild(document.createElement("cb-close"));
      if (!this.hasAttribute("no-minimize"))
        titlebar.appendChild(document.createElement("cb-minimize"));
      if (!this.hasAttribute("no-maximize"))
        titlebar.appendChild(document.createElement("cb-maximize"));

      const titleSpan = document.createElement("span");
      titleSpan.className = "cb-title";
      // Document-window chrome: file glyph + label + down chevron, with
      // the title itself acting as a click target (wired in app-mount).
      // The chrome opts in via the `document` attribute on cb-window so
      // non-document windows (Calc, Clock, etc.) don't carry the affordance.
      const isDocument = this.hasAttribute("document");
      const fileIcon = this.getAttribute("document-icon");
      if (isDocument) {
        titleSpan.setAttribute("data-document-title", "");
        if (fileIcon) {
          const ico = document.createElement("span");
          ico.className = "cb-title-icon px-icon " + fileIcon;
          titleSpan.appendChild(ico);
        }
      }
      const labelText = document.createElement("span");
      labelText.className = "cb-title-label";
      labelText.appendChild(document.createTextNode(label));
      if (labelSuffix) {
        const sfx = document.createElement("span");
        sfx.className = "cb-title-suffix";
        sfx.textContent = labelSuffix;
        labelText.appendChild(sfx);
      }
      titleSpan.appendChild(labelText);
      if (isDocument) {
        const chev = document.createElement("span");
        chev.className = "cb-title-chevron";
        chev.textContent = "▾";
        titleSpan.appendChild(chev);
      }
      titlebar.appendChild(titleSpan);

      titlebar.appendChild(document.createElement("cb-collapse"));
      this.appendChild(titlebar);
    }

    // Body ----------------------------------------------------------------
    // Every window renders its content inside a shadow root on cb-body, so
    // the page's selector-based CSS can't leak in and the app's DOM is
    // sealed from outside querying. The app's adopted stylesheets are set on
    // `_appSheets` by app-mount before connect (the shared base + the app's
    // own sheet); theme tokens + cursor vars still inherit through the
    // boundary. Apps read their content via `setup(win, root)` / `win.$root`.
    const body = document.createElement("cb-body");
    const shadow = body.attachShadow({ mode: "open" });
    if (this._appSheets) shadow.adoptedStyleSheets = this._appSheets;
    // `html.mobile` selectors can't cross the shadow boundary, so mirror the
    // mobile flag onto the body host. App shadow sheets target mobile
    // overrides with `:host([mobile]) …`.
    if (isMobile()) body.setAttribute("mobile", "");
    for (const c of bodyChildren) shadow.appendChild(c);
    this._contentRoot = shadow;
    this.appendChild(body);

    // Resize handle (unless suppressed) ----------------------------------
    if (!this.hasAttribute("no-resize")) {
      this._resize = document.createElement("cb-resize");
      this.appendChild(this._resize);
      this._wireResize(this._resize);
    }

    // Listeners -----------------------------------------------------------
    this._wireActivation();
    // `drag-anywhere` opts a windowed (titlebar-having) app into the same
    // whole-window drag wiring as no-titlebar windows: pointerdown anywhere
    // on the cb-window starts a drag, skipping the same interactive-element
    // list. Used by overlay-style apps where the body itself is the drag
    // affordance (Butler's character sprite, for example).
    const dragAnywhere = this.hasAttribute("drag-anywhere");
    this._wireDrag(titlebar && !dragAnywhere ? titlebar : this);
    if (titlebar) {
      titlebar.addEventListener("dblclick", (e) => {
        if (
          /** @type {HTMLElement} */ (e.target).closest(
            "cb-close, cb-collapse, [data-document-title]",
          )
        )
          return;
        this.toggleCollapse();
      });
    }

    registerWindow(this);
  }

  disconnectedCallback() {
    // Defer the unregister: a transient reparent (html-canvas capture moving
    // the window — or its #content ancestor — into a capture canvas and back)
    // fires disconnect then reconnect in the same tick. Unregistering
    // synchronously would drop the window from the manager and yank its
    // taskbar button for a frame. By the microtask, a reconnected window is
    // back in the document, so we only unregister windows that are genuinely
    // gone. registerWindow on reconnect is idempotent, so nothing re-fires.
    queueMicrotask(() => {
      if (!this.isConnected) unregisterWindow(this);
    });
  }

  // Activation ----------------------------------------------------------

  _wireActivation() {
    // Transient overlays (dialogs, sheets) opt out of the activation stack:
    // they're never the "active window", stay on top via their own z (modal
    // host / sheet sync), and must NOT swallow the first click on a body
    // control the way an inactive stack window does. Without this, a dialog —
    // which is never .active — would eat the click on its own OK/Done button.
    if (this.hasAttribute("no-activate")) return;
    this.addEventListener("pointerdown", (e) => {
      // macOS-style: the window controls (close / minimize / collapse)
      // act on a BACKGROUND window without raising or focusing it — you
      // can dismiss or shade an unfocused window in place, leaving the
      // current focus untouched. The control's own click handler still
      // fires (it stops propagation and calls into window-actions). We
      // skip activation entirely here so the window stays where it is in
      // the stack. Maximize is intentionally excluded — like macOS zoom,
      // maximizeWindow() brings its window forward.
      if (/** @type {HTMLElement} */ (e.target).closest("cb-close, cb-minimize, cb-collapse")) {
        return;
      }
      const wasInactive = !this.classList.contains("active");
      bringToFront(this);
      // Swallow the activation click so an interactive control inside
      // the body (button, link) doesn't fire from the click that just
      // brought the window forward. Skipped when the click landed on
      // the titlebar (chrome owns its own clicks) or the window has no
      // titlebar at all — chrome-free apps like Stickies need the click
      // to reach the textarea so focus/caret-placement still works.
      if (
        wasInactive &&
        !(/** @type {HTMLElement} */ (e.target).closest("cb-titlebar")) &&
        !this.hasAttribute("no-titlebar")
      ) {
        this.__swallowClick = true;
      }
    });
    this.addEventListener(
      "click",
      (e) => {
        if (this.__swallowClick) {
          e.preventDefault();
          e.stopPropagation();
          this.__swallowClick = false;
        }
      },
      true,
    );
  }

  // Drag ----------------------------------------------------------------

  _wireDrag(source) {
    // Pointer events instead of mouse events so touch drags utility windows
    // on mobile. Mouse input dispatches the same pointer events on
    // desktop, so behavior is unchanged there.
    //
    // `source` is normally the cb-titlebar. When it's the cb-window itself
    // we apply a broader skip list — chrome-free apps (no-titlebar) and
    // drag-anywhere apps (titlebar plus body-drag) both share this code-
    // path: drag from any non-interactive surface (excluding textareas,
    // inputs, buttons, the resize handle, anything marked data-no-drag).
    const wholeWindowSource = source === this;
    const noTitlebar = wholeWindowSource;
    source.addEventListener("pointerdown", (e) => {
      // Mobile: app windows are locked to maximized; only utility windows
      // (popover dialogs) remain draggable so they can be repositioned.
      if (isMobile() && !this.hasAttribute("utility")) return;
      if (e.button !== 0 && e.button !== -1) return;
      const t = /** @type {HTMLElement} */ (e.target);
      if (t.closest("cb-close, cb-minimize, cb-maximize, cb-collapse, [data-document-title]"))
        return;
      // Whole-window drag (no-titlebar / drag-anywhere): skip interactive
      // surfaces so a click on the body's textarea/buttons doesn't start a
      // drag. For isolated windows the body lives in a shadow root and
      // e.target retargets to the host, so walk the composed path (which
      // crosses the boundary) instead of closest() on the retargeted target.
      if (noTitlebar) {
        const interactive =
          'textarea, input, button, select, [contenteditable=""], [contenteditable="true"], cb-resize, [data-no-drag]';
        if (e.composedPath().some((el) => el instanceof Element && el.matches(interactive))) return;
      }
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      // Drag chain: this window plus its dock subtree (every cluster
      // member that transitively docks to this one). For the lead the
      // subtree is the whole cluster; for a subordinate it's just this
      // window and its docked descendants. ensureDefaultDocks fills in
      // dock-to on freshly-mounted clusters that haven't been laid out
      // yet, so dragging the lead carries its legacy bottom-chain too.
      // Dragging a subordinate marks the subtree detached so
      // reflowCluster ignores it until re-attach.
      const _dragGroup = this.getAttribute("group");
      if (_dragGroup) ensureDefaultDocks(_dragGroup);
      const members = collectDockSubtree(this);
      if (!this.hasAttribute("group-lead") && this.hasAttribute("group")) {
        for (const m of members) {
          if (!m.hasAttribute("group-lead")) m.dataset.detached = "1";
        }
      }
      const starts = members.map((el) => ({
        el,
        left: parseFloat(el.style.left) || 0,
        top: parseFloat(el.style.top) || 0,
      }));
      // Suppress all transitions on dragged members. The .fade-in class
      // adds `transform 0.5s` and a collapse can leave `top 0.15s` behind;
      // either would make per-frame drag updates tween visibly. Restored
      // on mouseup so the settling phase still animates.
      for (const s of starts) s.el.style.transition = "none";
      // Mark every dragged member with .dragging so apps can style during
      // an in-flight drag (opacity, etc.). Removed in onUp.
      for (const s of starts) s.el.classList.add("dragging");
      // Cursor override: browsers freeze the captured-element cursor at
      // pointerdown time for pointer-capture drags, so neither :active nor
      // a class added mid-drag on the dragged element reliably switches
      // the cursor. Forcing it via a class on <html> with a !important
      // universal selector (see cb-window.css) bypasses that — the cursor
      // applies wherever the pointer goes for the duration of the drag.
      // Opt-in via drag-anywhere so unrelated apps keep their default
      // window-drag cursor (move).
      const dragOverrideCursor = this.hasAttribute("drag-anywhere");
      if (dragOverrideCursor) document.documentElement.classList.add("cb-window-dragging");
      setResizingWindow(this);
      const half = CELL / 2;
      // Snap the lead's position, then apply the SAME delta + overshoot
      // to every other chain member. If a subordinate's start position
      // isn't CELL-aligned (e.g. left over from a collapse-shift), having
      // each member snap independently makes them quantize on different
      // sub-cell rhythms and jitter against each other during drag.
      const leadStart = starts[0];
      const onMove = (ev) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const rawL = leadStart.left + dx;
        const rawT = leadStart.top + dy;
        // Clamp before snapping so the titlebar can't be dragged off-
        // screen. The chain follows the lead's delta, so clamping the
        // lead clamps the whole cluster.
        const { left: cL, top: cT } = clampToViewport(this, rawL, rawT);
        const snapL = Math.round(cL / CELL) * CELL;
        const snapT = Math.round(cT / CELL) * CELL;
        const snapDx = snapL - leadStart.left;
        const snapDy = snapT - leadStart.top;
        // Sub-cell elastic — sourced from the clamped position so the
        // window stops cleanly at the edge instead of continuing to
        // jiggle by a few pixels (which read as a "weird resize").
        const dL = Math.max(-half, Math.min(half, cL - snapL));
        const dT = Math.max(-half, Math.min(half, cT - snapT));
        const offX = (dL * Math.abs(dL)) / half;
        const offY = (dT * Math.abs(dT)) / half;
        for (const s of starts) {
          s.el.style.left = s.left + snapDx + "px";
          s.el.style.top = s.top + snapDy + "px";
          s.el.style.transform = `translate(${offX}px, ${offY}px)`;
        }
      };
      const onUp = () => {
        // Restore transitions so the .settling phase can ease back to zero.
        for (const s of starts) s.el.style.transition = "";
        for (const s of starts) {
          s.el.classList.remove("dragging");
          s.el.classList.add("settling");
          s.el.style.transform = "translate(0, 0)";
        }
        if (dragOverrideCursor) document.documentElement.classList.remove("cb-window-dragging");
        setTimeout(() => {
          for (const s of starts) {
            s.el.classList.remove("settling");
            s.el.style.transform = "";
          }
        }, SETTLE_MS);
        setResizingWindow(null);
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        // Re-attach: ask the dock-finder which existing cluster member
        // edge the dropped head landed flush against. On a hit we set
        // dock-to/dock-side on the head only — its descendants keep
        // pointing at it, so the whole subtree slots back in. reflowCluster
        // then snaps everything to the parent's edge.
        if (this.dataset.detached && this.hasAttribute("group")) {
          const g = this.getAttribute("group");
          const hit = findDockTarget(this);
          if (hit) {
            this.dataset.dockTo = dockTitle(hit.target);
            this.dataset.dockSide = hit.side;
            for (const m of members) delete m.dataset.detached;
            reflowCluster(g);
            saveClusterDocks(g);
          }
        }
        for (const s of starts) {
          // A user-initiated move turns a tiled window back into a free-
          // floating one (matches macOS dragging a tiled window off its slot).
          s.el.classList.remove("snapped");
          delete s.el.dataset.snapRegion;
          s.el.dispatchEvent(new CustomEvent("cb-window-geom-changed"));
        }
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });
  }

  // Resize --------------------------------------------------------------

  _wireResize(handle) {
    handle.addEventListener("pointerdown", (e) => {
      // Mobile: app windows are locked to maximized — no manual resize.
      // Utility windows keep their handle so popover dialogs can grow.
      if (isMobile() && !this.hasAttribute("utility")) return;
      if (e.button !== 0 && e.button !== -1) return;
      // Don't allow resizing a collapsed window: the dragged height would
      // be stored as the new "restored" height, breaking the next expand.
      if (this.classList.contains("collapsed")) return;
      e.preventDefault();
      e.stopPropagation();
      const yOnly = this.hasAttribute("resize-y");
      const startX = e.clientX;
      const startY = e.clientY;
      const startW = this.offsetWidth;
      const startH = this.offsetHeight;
      setResizingWindow(this);
      const half = CELL / 2;
      let pendingW = startW,
        pendingH = startH;
      const groupName = this.getAttribute("group");

      const titlebar = /** @type {HTMLElement | null} */ (this.querySelector("cb-titlebar"));
      const body = /** @type {HTMLElement | null} */ (this.querySelector("cb-body"));
      const setHeight = (h) => {
        if (yOnly) {
          // resize-y windows have no inner scroll target — drive the outer
          // height and cb-body directly so the contents (canvas, playlist)
          // can fill the new size.
          this.style.height = h + "px";
          if (body && titlebar) {
            body.style.height = h - titlebar.offsetHeight + "px";
          }
        } else {
          this.applyHeight(h);
        }
      };
      // Per-window minimum sizes (manifest minWidth / minHeight) override
      // the global 220×60 floor. Apps with mandatory chrome (toolbar +
      // body + statusbar) set these so the user can't shrink past the
      // point where chrome would clip.
      //
      // A sentinel value of "content" measures the body's intrinsic
      // min-content size and uses that as the floor, so apps don't have
      // to hand-tune pixel values — the window can shrink as small as
      // its content lets it, but no smaller.
      // aspect-body="W/H": resize keeps the BODY locked to W:H — width
      // drives, height derives (body height + measured chrome). For
      // fixed-aspect canvases (TIC-80's 256×144 frame) where freeform
      // height would letterbox or squash the picture.
      const aspectAttr = this.getAttribute("aspect-body");
      let aspect = null;
      if (aspectAttr && body && !yOnly) {
        const [aw, ah] = aspectAttr.split("/").map(Number);
        if (aw > 0 && ah > 0) {
          aspect = {
            r: ah / aw,
            chromeW: startW - body.offsetWidth,
            chromeH: startH - body.offsetHeight,
          };
        }
      }
      const aspectH = (w) =>
        aspect ? Math.round((w - aspect.chromeW) * aspect.r) + aspect.chromeH : 0;
      const minWAttr = this.getAttribute("min-width");
      const minHAttr = this.getAttribute("min-height");
      let minW = parseInt(minWAttr, 10) || 220;
      let minH = parseInt(minHAttr, 10) || 60;
      if (minWAttr === "content" || minHAttr === "content") {
        const m = measureContentMin(this, body, titlebar);
        if (minWAttr === "content") minW = m.w;
        if (minHAttr === "content") minH = m.h;
      }
      const onMove = (ev) => {
        const rawW = yOnly ? startW : Math.max(minW, startW + ev.clientX - startX);
        const rawH = aspect ? aspectH(rawW) : Math.max(minH, startH + ev.clientY - startY);
        const snapW = yOnly ? startW : Math.max(minW, Math.round(rawW / CELL) * CELL);
        const snapH = aspect ? aspectH(snapW) : Math.max(minH, Math.round(rawH / CELL) * CELL);
        const dW = rawW - snapW;
        const dH = rawH - snapH;
        const easedW = snapW + (dW * Math.abs(dW)) / half;
        const easedH = aspect ? aspectH(easedW) : snapH + (dH * Math.abs(dH)) / half;
        pendingW = snapW;
        pendingH = snapH;
        if (!yOnly) this.style.width = easedW + "px";
        setHeight(easedH);
        // Re-layout the cluster from the lead so descendants of the
        // resized window follow its new bounds (bottom-docked panels
        // slide with height, right-docked panels slide with width, etc.).
        if (groupName) reflowCluster(groupName);
      };
      const onUp = () => {
        this.classList.add("settling");
        if (!yOnly) this.style.width = pendingW + "px";
        setHeight(pendingH);
        if (groupName) {
          reflowCluster(groupName);
          // Resizing can change which members overlap (a widened panel now
          // sitting under a sibling), so re-run the group's shadow-aware
          // z-ordering — otherwise a stale stack bleeds a neighbour's drop
          // shadow over the resized window until the next click.
          bringToFront(this);
        }
        setTimeout(() => this.classList.remove("settling"), SETTLE_MS);
        setResizingWindow(null);
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
        // Manual resize unsnaps a tiled window (it owns its size again).
        this.classList.remove("snapped");
        delete this.dataset.snapRegion;
        this.dispatchEvent(new CustomEvent("cb-window-geom-changed"));
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
    });
  }

  // Inner content height ------------------------------------------------

  applyHeight(h) {
    // Mobile windows fill the screen via flex layout on cb-body — bypass.
    if (isMobile()) return;
    // The body content lives in a shadow root laid out as a flex column
    // (see `cb-window > cb-body` in cb-window.css), so a height:100% / flex
    // child fills the space between chrome on its own. Set the outer height
    // and let it flow down — no reaching into the (sealed) shadow.
    this.style.height = h + "px";
  }

  // Public API used by cb-close, cb-collapse, archive toggle ------------

  activate() {
    bringToFront(this);
  }

  toggleCollapse() {
    const body = /** @type {HTMLElement} */ (this.querySelector("cb-body"));
    const titlebar = /** @type {HTMLElement | null} */ (this.querySelector("cb-titlebar"));
    const isCollapsed = this.classList.contains("collapsed");
    setResizingWindow(this);
    const clearFlag = () => setResizingWindow(null);

    // If a prior collapse/expand transition is still in flight, its
    // transitionend listener is still attached to cb-body. Interrupting
    // it by toggling again means the listener fires on our NEW transition
    // and runs its (stale) cleanup — which clears body.style.height,
    // reverting the window to its natural height. Strip any leftover.
    if (this._collapseHandler) {
      body.removeEventListener("transitionend", this._collapseHandler);
      this._collapseHandler = null;
    }

    const group = this.getAttribute("group");
    const myBottom = this.offsetTop + this.offsetHeight;
    // Only shift this window's own dock DESCENDANTS that sit stacked below
    // it — not every cluster window that happens to be lower on screen.
    // A geometric `offsetTop >= myBottom` over the whole group would drag
    // an unrelated sibling column (e.g. collapsing the right-docked
    // Playlist must not yank the left column's Sequencer up onto Viz). The
    // offsetTop filter still excludes right-docked descendants that are
    // top-aligned rather than stacked underneath.
    const below = group
      ? collectDockSubtree(this).filter(
          (m) => m !== this && !m.dataset.detached && m.offsetTop >= myBottom - 1,
        )
      : /** @type {HTMLElement[]} */ ([]);
    const shiftMembers = (dy) => {
      below.forEach((m) => {
        const top0 = parseFloat(m.style.top) || 0;
        m.style.transition = "top 0.15s ease";
        m.style.top = top0 + dy + "px";
      });
    };
    // Side-docked panels whose height tracks THIS window's column (e.g. the
    // Playlist pinned to the Amp+Viz column) shrink/grow with the same delta,
    // animated alongside the member shift, so their bottom stays glued to the
    // column bottom that's moving. Only panels whose column actually contains
    // this window are affected.
    const groupMembers = group
      ? /** @type {HTMLElement[]} */ ([
          ...document.querySelectorAll(`${WINDOW_SEL}[group="${group}"]:not([data-detached])`),
        ])
      : [];
    const colPanels = groupMembers.filter(
      (m) => m !== this && columnMembersFor(m, groupMembers).includes(this),
    );
    const shiftPanelHeights = (dy) => {
      colPanels.forEach((m) => {
        const h0 = parseFloat(m.style.height) || m.offsetHeight;
        m.style.transition = "height 0.15s ease";
        m.style.height = Math.max(0, h0 + dy) + "px";
      });
    };
    const clearMemberTransition = () => {
      below.forEach((m) => {
        m.style.transition = "";
      });
      colPanels.forEach((m) => {
        m.style.transition = "";
      });
    };
    // Outer window height tracks the body. If the window had an explicit
    // height set (Amp cluster + resized windows), we mirror the body
    // collapse on the cb-window itself so the outer box shrinks.
    const hadHeight = !!this.style.height;
    const fullOuterH = this.offsetHeight;
    const titlebarH = titlebar?.offsetHeight || 0;
    // offsetHeight - clientHeight gives the window's own vertical borders
    // (top + bottom). With our current chrome it's 1px for stand-alone
    // windows (top border only) and 0 for docked group subordinates (no
    // top border either). Without this term, the collapsed height was
    // `titlebarH` exactly — 1px short on stand-alone windows, which
    // clipped the titlebar's bottom border via overflow:hidden.
    const bordersV = this.offsetHeight - this.clientHeight;
    const collapsedH = titlebarH + bordersV;

    if (isCollapsed) {
      this.classList.remove("collapsed");
      // Prefer the stored pre-collapse outer height — scrollHeight is
      // unreliable here because content with `height:100%` collapses to
      // zero when its parent is zero, which would leave members below
      // at the collapsed position and visually detached.
      const stored = parseFloat(this.dataset.collapsedFromHeight || "");
      const target = stored ? Math.max(0, stored - collapsedH) : body.scrollHeight;
      body.style.height = "0px";
      void body.offsetHeight;
      body.style.height = target + "px";
      shiftMembers(target);
      shiftPanelHeights(target);
      if (hadHeight) {
        this.style.transition = "height 0.15s ease";
        this.style.height = (stored || collapsedH + target) + "px";
        delete this.dataset.collapsedFromHeight;
      }
      const self = this;
      this._collapseHandler = function onEnd(e) {
        if (e.propertyName !== "height") return;
        body.style.height = "";
        body.removeEventListener("transitionend", onEnd);
        self._collapseHandler = null;
        self.style.transition = "";
        clearMemberTransition();
        clearFlag();
      };
      body.addEventListener("transitionend", this._collapseHandler);
    } else {
      const oldH = body.offsetHeight;
      // Shift below-cluster members by the OUTER window's height change.
      const delta = fullOuterH - collapsedH;
      body.style.height = oldH + "px";
      void body.offsetHeight;
      this.classList.add("collapsed");
      body.style.height = "0px";
      shiftMembers(-delta);
      shiftPanelHeights(-delta);
      if (hadHeight) {
        this.dataset.collapsedFromHeight = fullOuterH + "";
        this.style.transition = "height 0.15s ease";
        this.style.height = collapsedH + "px";
      }
      const self = this;
      this._collapseHandler = function onEnd(e) {
        if (e.propertyName !== "height") return;
        body.removeEventListener("transitionend", onEnd);
        self._collapseHandler = null;
        self.style.transition = "";
        clearMemberTransition();
        clearFlag();
      };
      body.addEventListener("transitionend", this._collapseHandler);
    }
  }
}

customElements.define("cb-window", CbWindow);

// Pure structural elements: no behavior, just need a tag binding so the
// browser upgrades them properly and CSS tag selectors target known names.
class Inert extends HTMLElement {}
customElements.define("cb-titlebar", class extends Inert {});
customElements.define("cb-body", class extends Inert {});
// cb-toolbar is defined in cb-toolbar.js (it has click-delegation behavior).
customElements.define("cb-statusbar", class extends Inert {});
customElements.define("cb-resize", class extends Inert {});

// Click delegators: walk up to closest cb-window and call into the
// window-actions module. The button glyph is drawn entirely by CSS
// (::after pseudo-elements in cb-window.css) — these elements are just
// the clickable target.

function delegator(tag, action, onContext) {
  class El extends HTMLElement {
    connectedCallback() {
      if (this._wired) return;
      this._wired = true;
      this.addEventListener("click", (e) => {
        e.stopPropagation();
        const win = this.closest("cb-window");
        if (win) action(win, this);
      });
      if (onContext) {
        this.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const win = this.closest("cb-window");
          if (win) onContext(win, this, e);
        });
      }
    }
  }
  customElements.define(tag, El);
}

// Right-click the maximize button → macOS-style split-screen tiling menu.
const SNAP_MENU = [
  { region: "left", label: "Tile Window Left", icon: "px-snap-left" },
  { region: "right", label: "Tile Window Right", icon: "px-snap-right" },
  { region: "top", label: "Tile Window Top", icon: "px-snap-top" },
  { region: "bottom", label: "Tile Window Bottom", icon: "px-snap-bottom" },
  { separator: true },
  { region: "top-left", label: "Top Left", icon: "px-snap-top-left" },
  { region: "top-right", label: "Top Right", icon: "px-snap-top-right" },
  { region: "bottom-left", label: "Bottom Left", icon: "px-snap-bottom-left" },
  { region: "bottom-right", label: "Bottom Right", icon: "px-snap-bottom-right" },
];

function openSnapMenu(win, button) {
  if (win.hasAttribute("no-maximize")) return;
  const maximized = win.classList.contains("maximized");
  const snapRegion = win.dataset.snapRegion;
  const items = [
    {
      label: maximized ? "Restore" : "Maximize",
      icon: "px-expand",
      current: maximized,
      action: () => toggleMaximize(win),
    },
    { separator: true },
    ...SNAP_MENU.map((m) =>
      m.separator
        ? { separator: true }
        : {
            label: m.label,
            icon: m.icon,
            current: snapRegion === m.region,
            action: () => snapWindow(win, m.region),
          },
    ),
  ];
  const rect = button.getBoundingClientRect();
  openMenu({ x: rect.left, y: rect.bottom + 2, items });
}

delegator("cb-close", (win) => closeWindow(win));
delegator("cb-minimize", (win) => minimizeWindow(win));
delegator(
  "cb-maximize",
  (win) => toggleMaximize(win),
  (win, button) => openSnapMenu(win, button),
);
delegator("cb-collapse", (win) => win.toggleCollapse());
