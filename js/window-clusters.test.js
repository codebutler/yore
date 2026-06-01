import { test, expect, beforeEach, afterEach } from "bun:test";
import { dockTitle, isDescendantOf, findDockTarget } from "./window-clusters.js";

// The cluster algorithm is carried byte-for-byte from v1 (only the WM import
// path changed for the v2 restructure). These tests pin its two framework-
// agnostic geometry functions — isDescendantOf (the re-dock cycle guard) and
// findDockTarget (edge-snap detection) — so the carry can't silently regress.
//
// Both read the DOM, so we install a MINIMAL fake document/window over the
// querySelector-by-attribute + offset/style surface they touch. CELL is 10 (see
// js/state.js), so the snap threshold is 2*CELL=20 and the min overlap 3*CELL=30.

// A fake cb-window element. Attributes back getAttribute/hasAttribute; dataset
// is a plain object (dockTo/dockSide/detached); inline left/top via style;
// offsetWidth/Height as measured size.
function makeWin({ name, group, lead, dockTo, detached, left = 0, top = 0, w = 100, h = 100 }) {
  const attrs = {};
  if (name != null) attrs.name = name;
  if (group != null) attrs.group = group;
  if (lead) attrs["group-lead"] = "";
  const dataset = {};
  if (dockTo != null) dataset.dockTo = dockTo;
  if (detached) dataset.detached = "1";
  return {
    _attrs: attrs,
    dataset,
    style: { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` },
    offsetWidth: w,
    offsetHeight: h,
    getAttribute(k) {
      return k in attrs ? attrs[k] : null;
    },
    hasAttribute(k) {
      return k in attrs;
    },
  };
}

let WINDOWS = [];

// Tiny attribute-selector matcher for the exact selector shapes the cluster
// code uses: cb-window[group="g"], with optional [name="n"].
function matches(win, selector) {
  const groupM = selector.match(/group="([^"]*)"/);
  if (groupM && win.getAttribute("group") !== groupM[1]) return false;
  const nameM = selector.match(/name="([^"]*)"/);
  if (nameM && win.getAttribute("name") !== nameM[1]) return false;
  return true;
}

beforeEach(() => {
  WINDOWS = [];
  globalThis.document = {
    querySelectorAll: (sel) => WINDOWS.filter((w) => matches(w, sel)),
    querySelector: (sel) => WINDOWS.find((w) => matches(w, sel)) || null,
  };
});

afterEach(() => {
  delete globalThis.document;
});

test("dockTitle reads the name attribute", () => {
  const w = makeWin({ name: "Player" });
  expect(dockTitle(w)).toBe("Player");
});

test("isDescendantOf: a member docked to the ancestor is a descendant", () => {
  const lead = makeWin({ name: "Player", group: "amp", lead: true });
  const child = makeWin({ name: "Viz", group: "amp", dockTo: "Player" });
  WINDOWS = [lead, child];
  expect(isDescendantOf(child, lead)).toBe(true);
});

test("isDescendantOf: transitive chain is followed", () => {
  const lead = makeWin({ name: "Player", group: "amp", lead: true });
  const mid = makeWin({ name: "Viz", group: "amp", dockTo: "Player" });
  const leaf = makeWin({ name: "Playlist", group: "amp", dockTo: "Viz" });
  WINDOWS = [lead, mid, leaf];
  expect(isDescendantOf(leaf, lead)).toBe(true);
});

test("isDescendantOf: unrelated member is not a descendant", () => {
  const lead = makeWin({ name: "Player", group: "amp", lead: true });
  const other = makeWin({ name: "Other", group: "amp" });
  WINDOWS = [lead, other];
  expect(isDescendantOf(other, lead)).toBe(false);
});

test("isDescendantOf: ancestor without a group is never an ancestor", () => {
  const lead = makeWin({ name: "Player" }); // no group
  const child = makeWin({ name: "Viz", dockTo: "Player" });
  expect(isDescendantOf(child, lead)).toBe(false);
});

test("findDockTarget: snaps to the bottom edge of a near neighbour", () => {
  // dragged sits just below target (gap < 2*CELL=20), horizontally overlapping
  // by its full width (>= 3*CELL=30) → docks to target's bottom.
  const target = makeWin({ name: "Player", group: "amp", left: 0, top: 0, w: 100, h: 100 });
  const dragged = makeWin({ name: "Viz", group: "amp", left: 0, top: 110, w: 100, h: 100 });
  WINDOWS = [target, dragged];
  const r = findDockTarget(dragged);
  expect(r).not.toBeNull();
  expect(r.target).toBe(target);
  expect(r.side).toBe("bottom"); // dragged is below target's bottom edge
});

test("findDockTarget: snaps to the right edge of a near neighbour", () => {
  const target = makeWin({ name: "Player", group: "amp", left: 0, top: 0, w: 100, h: 100 });
  const dragged = makeWin({ name: "Playlist", group: "amp", left: 110, top: 0, w: 100, h: 100 });
  WINDOWS = [target, dragged];
  const r = findDockTarget(dragged);
  expect(r).not.toBeNull();
  expect(r.target).toBe(target);
  expect(r.side).toBe("right");
});

test("findDockTarget: returns null when too far to snap", () => {
  const target = makeWin({ name: "Player", group: "amp", left: 0, top: 0, w: 100, h: 100 });
  const dragged = makeWin({ name: "Viz", group: "amp", left: 0, top: 300, w: 100, h: 100 });
  WINDOWS = [target, dragged];
  expect(findDockTarget(dragged)).toBeNull();
});

test("findDockTarget: insufficient perpendicular overlap does not snap", () => {
  // Vertically adjacent (gap 10 < 20) but horizontal overlap only 10 < 30.
  const target = makeWin({ name: "Player", group: "amp", left: 0, top: 0, w: 100, h: 100 });
  const dragged = makeWin({ name: "Viz", group: "amp", left: 90, top: 110, w: 100, h: 100 });
  WINDOWS = [target, dragged];
  expect(findDockTarget(dragged)).toBeNull();
});

test("findDockTarget: skips detached candidates", () => {
  const target = makeWin({
    name: "Player",
    group: "amp",
    detached: true,
    left: 0,
    top: 0,
    w: 100,
    h: 100,
  });
  const dragged = makeWin({ name: "Viz", group: "amp", left: 0, top: 110, w: 100, h: 100 });
  WINDOWS = [target, dragged];
  expect(findDockTarget(dragged)).toBeNull();
});

test("findDockTarget: a window with no group never docks", () => {
  const dragged = makeWin({ name: "Loner", left: 0, top: 0 }); // no group
  expect(findDockTarget(dragged)).toBeNull();
});
