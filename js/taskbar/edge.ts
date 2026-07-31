// Taskbar docking edge — which side of the screen the bar lives on.
// XP-style: the bar can dock to bottom (default), top, left, or right.
// The choice is persisted to localStorage and survives reloads.
//
// This module owns the single WM strut for the bar: changing edges
// re-reserves the strut on the new side (and switches the reserved axis
// between the bar's height and its width), so the working area the WM
// keeps windows out of always tracks the bar's current position.
//
// Mobile (Windows CE layout) is locked to the top edge — docking is a
// desktop affordance only.

import { reserveStrut } from "../window-manager/index.ts";
import { storage } from "../app-state.ts";
import { emit } from "../bus.ts";
import { isMobile } from "../mobile.ts";

export const TOPIC_EDGE = "yore.taskbar.edge";
const KEY = "yore.taskbar.edge";
const VALID = ["bottom", "top", "left", "right"];

let currentEdge = "bottom";
let releaseStrut: (() => void) | null = null;
let barEl: HTMLElement | null = null;

export function isVertical(edge = currentEdge) {
  return edge === "left" || edge === "right";
}

export function getEdge() {
  return currentEdge;
}

// Nearest screen edge for a viewport point — used by the drag handler to
// pick a dock target as the cursor moves.
export function edgeForPoint(x: number, y: number) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const dist = { left: x, right: w - x, top: y, bottom: h - y };
  const edges = Object.keys(dist) as (keyof typeof dist)[];
  return edges.reduce((a, b) => (dist[b] < dist[a] ? b : a));
}

// Stamp the edge onto the DOM, re-reserve the WM strut, optionally
// persist, and broadcast so floaters (start menu, volume flyout) can
// re-anchor.
export function applyEdge(edge: string, { persist = true } = {}) {
  if (!VALID.includes(edge)) return;
  currentEdge = edge;
  document.documentElement.dataset.taskbarEdge = edge;
  if (barEl) barEl.dataset.edge = edge;

  releaseStrut?.();
  releaseStrut = reserveStrut({
    edge,
    // Function form so display:none (saver-active) collapses the strut to
    // 0 automatically. Vertical edges reserve the bar's width; horizontal
    // edges reserve its height.
    size: () => (!barEl ? 0 : isVertical(edge) ? barEl.offsetWidth : barEl.offsetHeight),
  });

  if (persist && !isMobile()) storage.set(KEY, edge);
  emit(TOPIC_EDGE, edge);
}

// Called once at taskbar init with the live <yore-taskbar> element.
export function initEdge(bar: HTMLElement) {
  barEl = bar;
  // Mobile is pinned to the top; desktop restores the saved edge.
  // (storage.get's defaultValue param is typed `null`-only, so apply the
  // "bottom" fallback with ?? — identical semantics.)
  const saved = isMobile() ? "top" : (storage.get(KEY) ?? "bottom");
  applyEdge(VALID.includes(saved) ? saved : "bottom", { persist: false });
}
