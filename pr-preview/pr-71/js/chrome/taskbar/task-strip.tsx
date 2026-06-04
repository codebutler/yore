// Task strip — window-switcher flex region.
//
// TaskStrip() returns a Box(data-task-strip) whose children are a KEYED list
// (each TaskButton carries key={instanceKey}), driven by a createSignal that
// refresh() updates on pc-os/apps.onWindowsChange. Keyed reconcile keeps each
// button's DOM node STABLE across re-renders, so it can animate enter/leave and
// survive a drag. Per-button appearance (active/min/attention/label) is
// DECLARATIVELY reactive inside TaskButton (it reads the reactive windows()
// source — see pc-os/apps); this strip only orchestrates the LIST: order, the
// enter stamp, and the leave linger (a departing button stays in the list,
// collapsing, for TASK_BTN_LEAVE_MS before it's dropped).
//
// DnD reorder: HTML5 draggable + onDragStart/onDrop on each button. The drag
// source key is held in a closure var (same-frame, same-compartment — no host
// object crosses). Drop target uses insertion-order midpoint to choose
// before/after via the userOrder array. 0 DOM ops.
//
// 0 DOM ops in this file. All host interaction via BoxController + pc-os caps.
import { Box } from "pc-ui";
import type { BoxController } from "pc-ui";
import { createSignal } from "solid";
import type { TaskWindow } from "pc-os/apps";
import {
  windows,
  onWindowsChange,
  activateWindow,
  minimizeWindow,
  restoreWindow,
} from "pc-os/apps";
import { timeout } from "pc-os/time";
import { TaskButton } from "./task-button.tsx";

// ── Strip container style ─────────────────────────────────────────────────────
// v1 .cb-tasks: flex:1, gap:2px, padding:2px, overflow:hidden.
const STRIP_STYLE = {
  display: "flex",
  alignItems: "stretch",
  flex: "1 1 auto",
  minWidth: "0",
  gap: "2px",
  padding: "2px",
  overflow: "hidden",
} as const;

// ── Leave animation delay ─────────────────────────────────────────────────────
const TASK_BTN_LEAVE_MS = 200; // v1 task-buttons.js:119 setTimeout 200ms

// ── TaskStrip component ───────────────────────────────────────────────────────

/**
 * Task strip — keyed list of task buttons over the reactive pc-os/apps.windows()
 * source. Returns an inert spec. 0 DOM ops.
 */
export function TaskStrip() {
  const [wins, setWins] = createSignal<TaskWindow[]>([]);

  // instanceKey → button BoxController, for the enter/leave data-state stamps
  // (the only state this strip drives; appearance is reactive inside TaskButton).
  const controllers = new Map<string, BoxController>();
  // Drag-reorder display order. A key STAYS here while its button animates out,
  // so the leaving button keeps its slot until the timer below removes it.
  const userOrder: string[] = [];
  // Last-known entry per key — lets a leaving key keep rendering its button
  // (collapsing) after it's gone from windows().
  const lastEntry = new Map<string, TaskWindow>();
  // Keys currently animating OUT — held in userOrder until their timer fires.
  const leaving = new Set<string>();
  // Cancel handles for in-flight leave timers, so a window that reappears within
  // the linger window (e.g. a singleton closed then relaunched) cancels its
  // pending removal instead of being evicted out from under itself.
  const leaveTimers = new Map<string, () => void>();

  // DnD state — source key captured on dragstart (same-frame, no host object).
  let dragSourceKey: string | null = null;

  // The rendered list: userOrder resolved to entries (includes live + leaving).
  function buildList(): TaskWindow[] {
    return userOrder
      .map((k) => lastEntry.get(k))
      .filter((w): w is TaskWindow => w !== undefined);
  }

  function refresh(): void {
    const current = windows().filter((w) => w.taskbarEligible);
    const liveKeys = new Set(current.map((w) => w.instanceKey));
    for (const w of current) lastEntry.set(w.instanceKey, w);

    // A key returning while it was animating out → cancel its leave AND its
    // pending removal timer. (Deleting the current key during Set iteration is
    // well-defined — no snapshot needed.)
    for (const key of leaving) {
      if (liveKeys.has(key)) {
        leaving.delete(key);
        leaveTimers.get(key)?.();
        leaveTimers.delete(key);
        controllers.get(key)?.setAttribute("data-state", null);
      }
    }

    // Newcomers → append to userOrder (existing keys keep their drag position).
    const known = new Set(userOrder);
    for (const w of current) {
      if (!known.has(w.instanceKey)) userOrder.push(w.instanceKey);
    }

    // A live key now gone → start its leave: keep its slot + collapse it
    // (data-state="leaving"), then drop it from userOrder after the animation.
    for (const key of userOrder) {
      if (liveKeys.has(key) || leaving.has(key)) continue;
      leaving.add(key);
      controllers.get(key)?.setAttribute("data-state", "leaving");
      const capturedKey = key;
      const cancel = timeout(TASK_BTN_LEAVE_MS, () => {
        leaving.delete(capturedKey);
        leaveTimers.delete(capturedKey);
        controllers.delete(capturedKey);
        lastEntry.delete(capturedKey);
        const i = userOrder.indexOf(capturedKey);
        if (i >= 0) userOrder.splice(i, 1);
        setWins(buildList());
      });
      leaveTimers.set(capturedKey, cancel);
    }

    setWins(buildList());
  }

  // Initial render + subscription.
  refresh();
  onWindowsChange(() => refresh());

  // ── Click handler ───────────────────────────────────────────────────────
  function onTaskClick(key: string): void {
    const win = windows().find((w) => w.instanceKey === key);
    if (!win) return;
    if (win.minimized) { restoreWindow(key); return; }
    if (win.active) { minimizeWindow(key); return; }
    activateWindow(key);
  }

  // ── DnD reorder helpers ─────────────────────────────────────────────────
  function handleDrop(targetKey: string, insertBefore: boolean): void {
    const src = dragSourceKey;
    dragSourceKey = null;
    if (!src || src === targetKey) return;
    const srcIdx = userOrder.indexOf(src);
    const tgtIdx = userOrder.indexOf(targetKey);
    if (srcIdx < 0 || tgtIdx < 0) return;
    // Remove src, then insert before or after target based on cursor half.
    userOrder.splice(srcIdx, 1);
    const newTgt = userOrder.indexOf(targetKey);
    const insertIdx = insertBefore ? newTgt : newTgt + 1;
    userOrder.splice(insertIdx, 0, src);
    // Only the order changed (not the window set), so re-emit directly. Keyed
    // reconcile MOVES the existing nodes — the dragged node is never destroyed,
    // so the native drag gesture completes cleanly.
    setWins(buildList());
  }

  // ── Controller ready (enter animation) ─────────────────────────────────
  function onControllerReady(ctrl: BoxController, key: string): void {
    const isNew = !controllers.has(key);
    controllers.set(key, ctrl);
    if (isNew) {
      ctrl.setAttribute("data-state", "entering");
      timeout(16, () => { ctrl.setAttribute("data-state", null); });
    }
  }

  return (
    <Box style={STRIP_STYLE} data-task-strip="">
      {() =>
        wins().map((win) => (
          <TaskButton
            win={win}
            key={win.instanceKey}
            onTaskClick={onTaskClick}
            onControllerReady={onControllerReady}
            onDragStart={() => { dragSourceKey = win.instanceKey; }}
            onDrop={(insertBefore: boolean) => { handleDrop(win.instanceKey, insertBefore); }}
          />
        ))
      }
    </Box>
  );
}
