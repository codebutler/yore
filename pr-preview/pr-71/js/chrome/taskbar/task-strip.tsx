// Task strip — reactive window-switcher flex region.
//
// TaskStrip() returns a reactive Box(data-task-strip) whose children are driven
// by a createSignal<TaskWindow[]> updated whenever pc-os/apps.onWindowsChange
// fires. Per-button reactive state (active/min/attention) is handled inside
// TaskButton's own controllerRef createEffect so only the affected spec node
// updates. Enter/leave animation stamps (data-state) are applied via
// BoxController.setAttribute on the button node after the reactive list updates.
//
// DnD reorder: HTML5 draggable + onDragStart/onDrop on each button. The drag
// source key is stored in a module-level variable (same-frame, same-compartment —
// no host object crosses). Drop target uses insertion-order midpoint to choose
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

// ── User-order list ──────────────────────────────────────────────────────────
// Maintains drag-reorder ordering across renders.
let userOrder: string[] = [];

function syncUserOrder(current: TaskWindow[]): void {
  const allKeys = new Set(current.map((w) => w.instanceKey));
  // Prune stale keys.
  for (let i = userOrder.length - 1; i >= 0; i--) {
    if (!allKeys.has(userOrder[i])) userOrder.splice(i, 1);
  }
  // Append newcomers.
  const userSet = new Set(userOrder);
  for (const w of current) {
    if (!userSet.has(w.instanceKey)) userOrder.push(w.instanceKey);
  }
}

// ── TaskStrip component ───────────────────────────────────────────────────────

/**
 * Task strip — reactive list of task buttons driven by pc-os/apps.windows().
 * Returns an inert reactive spec. 0 DOM ops.
 */
export function TaskStrip() {
  const [wins, setWins] = createSignal<TaskWindow[]>([]);

  // Map of instanceKey → BoxController for enter/leave animation.
  const controllers = new Map<string, BoxController>();
  // Track which keys were in the previous render to detect leaves.
  let prevKeys = new Set<string>();

  // DnD state — source key captured on dragstart (same-frame, no host object).
  let dragSourceKey: string | null = null;

  function refresh(): void {
    const current = windows().filter((w) => w.taskbarEligible);
    syncUserOrder(current);

    // Sort by userOrder.
    const entryMap = new Map(current.map((w) => [w.instanceKey, w]));
    const ordered = userOrder
      .map((k) => entryMap.get(k))
      .filter((w): w is TaskWindow => w !== undefined);

    // Detect leaving keys (present in prev, absent in new).
    const nextKeys = new Set(ordered.map((w) => w.instanceKey));
    for (const key of prevKeys) {
      if (!nextKeys.has(key)) {
        const ctrl = controllers.get(key);
        if (ctrl) {
          ctrl.setAttribute("data-state", "leaving");
          const capturedKey = key;
          timeout(TASK_BTN_LEAVE_MS, () => {
            controllers.delete(capturedKey);
          });
        }
      }
    }
    prevKeys = nextKeys;

    setWins(ordered);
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
    refresh();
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
