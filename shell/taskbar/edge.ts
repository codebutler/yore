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

import { reserveStrut, strutsChanged } from "../../sdk/system/windows/internal/index.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { emit } from "../../sdk/system/bus.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Dispose } from "../../sdk/platform/display.ts";
import { primaryScreen } from "../../sdk/platform/screens.ts";
import { viewportSafeArea } from "../../sdk/platform/viewport.ts";
import { flagLog } from "../../sdk/platform/perf-debug.ts";

/** `localStorage["yore.taskbar.strutDebug"]="1"` traces the taskbar's strut:
 *  each size the window system reads and each laid-out size the bar reports
 *  (`[taskbar-strut]`). */
const STRUT_DEBUG = "yore.taskbar.strutDebug";

interface TaskbarBounds {
  rect(): { readonly width: number; readonly height: number };
  /** The bar's own laid-out size changed (its first layout included). */
  onOwnResize(handler: () => void): void;
}

import { TOPIC_EDGE } from "../../sdk/system/windows/state.ts";
export { TOPIC_EDGE };
const KEY = "yore.taskbar.edge";
export type TaskbarEdge = "bottom" | "top" | "left" | "right";
const VALID: readonly TaskbarEdge[] = ["bottom", "top", "left", "right"];

const edgeState = signal<TaskbarEdge>("bottom");
export const taskbarEdge: ReadSignal<TaskbarEdge> = { get: () => edgeState.get() };
let releaseStrut: (() => void) | null = null;
let bar: TaskbarBounds | null = null;
// Whether `bar` has been laid out. Before its first layout a widget's box is
// the whole screen, so a strut read then claims every pixel and the window
// system clamps every open window to y 0 (#2888).
let barLaidOut = false;
let ownerToken = 0;

export function isVertical(edge: string = edgeState.get()) {
  return edge === "left" || edge === "right";
}

export function getEdge(): TaskbarEdge {
  return edgeState.get();
}

// Nearest edge of the bar's screen for a viewport point — used by the drag handler to
// pick a dock target as the cursor moves.
export function edgeForPoint(x: number, y: number): TaskbarEdge {
  const { left, top, width, height } = primaryScreen();
  const dist = {
    left: x - left,
    right: left + width - x,
    top: y - top,
    bottom: top + height - y,
  };
  const edges = Object.keys(dist) as (keyof typeof dist)[];
  return edges.reduce((a, b) => (dist[b] < dist[a] ? b : a));
}

// Update the edge signal, re-reserve the WM strut, optionally persist, and
// broadcast so floaters (start menu, volume flyout) can re-anchor.
export function applyEdge(edge: string, { persist = true } = {}): void {
  if (!VALID.includes(edge as TaskbarEdge)) return;
  const next = edge as TaskbarEdge;
  edgeState.set(next);

  releaseStrut?.();
  releaseStrut = reserveStrut({
    edge: next,
    // Function form so display:none (saver-active) collapses the strut to
    // 0 automatically. Vertical edges reserve the bar's width; horizontal
    // edges reserve its height.
    size: () => {
      if (!bar || !barLaidOut) {
        flagLog(STRUT_DEBUG, "taskbar-strut", "size", next, 0, bar ? "not laid out" : "no bar");
        return 0;
      }
      const rect = bar.rect();
      // The bar pads into the host's safe area on its edge (composition.ts);
      // the working area already leaves that out, so the strut is the rest.
      const thickness = isVertical(next) ? rect.width : rect.height;
      const inset = viewportSafeArea()[next];
      const size = Math.max(0, thickness - inset);
      flagLog(STRUT_DEBUG, "taskbar-strut", "size", next, size, rect.width, rect.height, inset);
      return size;
    },
  });

  if (persist && !isMobile()) storage.set(KEY, next);
  emit(TOPIC_EDGE, next);
}

// Called once at taskbar init with the live taskbar widget. The disposer is
// intentionally returned to make the WM strut and this module's reference
// release together when the taskbar is torn down.
export function initEdge(taskbar: TaskbarBounds): Dispose {
  const token = ++ownerToken;
  bar = taskbar;
  barLaidOut = false;
  // Every size the bar reports moves the work area: the first one gives
  // the strut its size, a later one (an edge change, a taller bar) resizes
  // it, and the window system keeps windows in the new area.
  taskbar.onOwnResize(() => {
    if (bar !== taskbar || ownerToken !== token) return;
    flagLog(STRUT_DEBUG, "taskbar-strut", "bar resized", taskbar.rect());
    barLaidOut = true;
    strutsChanged();
    // The work area changed shape, as on a re-dock: floaters and the
    // desktop's icons re-anchor to it.
    emit(TOPIC_EDGE, edgeState.get());
  });
  // Mobile is pinned to the top; desktop restores the saved edge.
  // (storage.get's defaultValue param is typed `null`-only, so apply the
  // "bottom" fallback with ?? — identical semantics.)
  const saved = isMobile() ? "top" : (storage.get(KEY) ?? "bottom");
  applyEdge(VALID.includes(saved as TaskbarEdge) ? saved : "bottom", { persist: false });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    if (bar !== taskbar || ownerToken !== token) return;
    releaseStrut?.();
    releaseStrut = null;
    bar = null;
    barLaidOut = false;
  };
}
