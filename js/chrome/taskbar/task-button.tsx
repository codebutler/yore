// Task button — a single window-switcher button in the task strip.
//
// TaskButton({ win }) returns an inert reactive spec. Reactive state
// (active/minimized/attention) is applied via BoxController.setStyle/setAttribute
// in createEffect so only the affected button updates — no full strip re-render.
// 0 DOM ops: no realize/document/window, no globalThis.innerWidth.
//
// The enter/leave animation stamps (data-state="entering"/"leaving") are set by
// TaskStrip on the BoxController after the button enters the reactive list.
import { Box, Text } from "pc-ui";
import type { BoxController, DragPayload } from "pc-ui";
import { Icon } from "pc-ui";
import { createEffect } from "solid";
import type { TaskWindow } from "pc-os/apps";
import {
  activateWindow,
  minimizeWindow,
  restoreWindow,
  closeWindow,
  toggleMaximize,
  windows,
  isPinnedToTaskbar,
  findPinByTarget,
  pinToTaskbar,
  unpinFromTaskbar,
} from "pc-os/apps";
import { openContextMenu } from "pc-os/menu";
import {
  taskButtonRecipe,
  taskGlyphStyle,
  taskAvatarStyle,
  taskLabelStyle,
} from "./task-button-recipe.ts";

// ── Attention keyframes ID ─────────────────────────────────────────────────────
// @keyframes live at top level in the global sheet (boot.ts injects
// cb-task-attention into document.head before any button animates).
// The animation name is stable (cb-task-attention) matching the v1 keyframe.
const TASK_ATTENTION_ANIMATION = "cb-task-attention 1.4s ease-in-out infinite";
const TASK_ATTENTION_BORDER = "rgb(var(--c-accent) / 0.85)";

// ── Context menu builder ──────────────────────────────────────────────────────

async function openTaskContextMenu(
  win: TaskWindow,
  x: number,
  y: number,
): Promise<void> {
  const activeAndNotMin = win.active && !win.minimized && !win.maximized;

  const pinTarget = win.appPath ?? null;
  const pinned = pinTarget ? await isPinnedToTaskbar(pinTarget) : false;

  type MenuItem = { label: string; disabled?: boolean; onSelect: () => void } | { separator: true };
  const items: MenuItem[] = [
    {
      label: "Restore",
      disabled: activeAndNotMin,
      onSelect: () => {
        // v1 task-buttons.js: minimized → restore; otherwise bring to front
        // (a maximized window stays maximized — Restore only un-minimizes).
        if (win.minimized) restoreWindow(win.instanceKey);
        else activateWindow(win.instanceKey);
      },
    },
    {
      label: "Minimize",
      disabled: !win.canMinimize || win.minimized,
      onSelect: () => minimizeWindow(win.instanceKey),
    },
    {
      label: win.maximized ? "Unmaximize" : "Maximize",
      disabled: !win.canMaximize,
      onSelect: () => toggleMaximize(win.instanceKey),
    },
  ];

  if (pinTarget) {
    items.push({ separator: true });
    items.push({
      label: pinned ? "Unpin from Taskbar" : "Pin to Taskbar",
      onSelect: () => {
        if (pinned) {
          void findPinByTarget(pinTarget).then((pinPath) => {
            if (pinPath) {
              void unpinFromTaskbar(pinPath).catch((err: unknown) => {
                console.error("[task-button] unpin failed:", err);
              });
            }
          });
        } else {
          void pinToTaskbar({
            name: win.title,
            target: pinTarget,
            icon: win.icon,
          }).catch((err: unknown) => {
            console.error("[task-button] pin failed:", err);
          });
        }
      },
    });
  }

  items.push({ separator: true });
  items.push({
    label: "Close",
    disabled: !win.canClose,
    onSelect: () => closeWindow(win.instanceKey),
  });

  openContextMenu(x, y, items);
}

// ── TaskButton component ──────────────────────────────────────────────────────

export interface TaskButtonProps {
  win: TaskWindow;
  /** Called by TaskStrip when the button is clicked. */
  onTaskClick: (key: string) => void;
  /** Called by TaskStrip to wire enter animation. */
  onControllerReady: (ctrl: BoxController, key: string) => void;
  /** Called on HTML5 dragstart (drag source capture). */
  onDragStart: () => void;
  /**
   * Called on HTML5 drop — yields whether the drop lands before or after
   * this button so TaskStrip can place the dragged item correctly.
   */
  onDrop: (insertBefore: boolean) => void;
}

/**
 * Single task button spec. Reactive state (active/min/attention) is applied
 * imperatively in a controllerRef createEffect — avoids full strip re-render.
 */
export function TaskButton({ win, onTaskClick, onControllerReady, onDragStart, onDrop }: TaskButtonProps) {
  const baseStyle = taskButtonRecipe();

  const glyphChild = win.iconImg
    ? (
      <Box
        style={{
          ...taskAvatarStyle,
          backgroundImage: `url(${win.iconImg})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
        }}
        data-task-avatar=""
      />
    )
    : <Icon name={win.icon} size={14} style={taskGlyphStyle} />;

  // Reactive label: windows() is a reactive source, so this re-runs on rename
  // (v1 follows the title). The keyed item's createRoot keeps the binding alive
  // across list re-renders; falls back to the captured entry while the window is
  // animating out (already gone from windows()).
  const label = (): string => {
    const current = windows().find((w) => w.instanceKey === win.instanceKey);
    return current?.taskLabel ?? current?.title ?? win.taskLabel ?? win.title;
  };

  // Captured controller — set by controllerRef, read by drag handlers.
  let selfCtrl: BoxController | null = null;

  return (
    <Box
      role="button"
      style={baseStyle}
      data-task-button={win.instanceKey}
      draggable={true}
      onClick={() => onTaskClick(win.instanceKey)}
      onContextMenu={(e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
        e.preventDefault();
        e.stopPropagation();
        void openTaskContextMenu(win, e.clientX, e.clientY);
      }}
      onDragStart={(payload: DragPayload) => {
        payload.setData("application/x-cb-task-reorder", win.instanceKey);
        payload.effectAllowed = "move";
        selfCtrl?.setAttribute("data-dragging", "");
        onDragStart();
      }}
      onDragEnd={() => {
        // Fires on the source button after drop or cancellation — clears the in-flight dim.
        selfCtrl?.setAttribute("data-dragging", null);
      }}
      onDragOver={(payload: DragPayload, point: { x: number; y: number }) => {
        if (!payload.hasType("application/x-cb-task-reorder")) return;
        payload.dropEffect = "move";
        // Compute before/after based on cursor vs element midpoint.
        if (selfCtrl) {
          const rect = selfCtrl.getBoundingClientRect();
          const before = point.x < rect.left + rect.width / 2;
          selfCtrl.setAttribute("data-drop-before", before ? "" : null);
          selfCtrl.setAttribute("data-drop-after", before ? null : "");
        }
      }}
      onDragLeave={() => {
        // Pointer left this button without dropping — clear the drop indicators.
        selfCtrl?.setAttribute("data-drop-before", null);
        selfCtrl?.setAttribute("data-drop-after", null);
      }}
      onDrop={(payload: DragPayload, point: { x: number; y: number }) => {
        if (!payload.hasType("application/x-cb-task-reorder")) return;
        selfCtrl?.setAttribute("data-drop-before", null);
        selfCtrl?.setAttribute("data-drop-after", null);
        // Determine before/after at drop time from the cursor vs midpoint.
        let insertBefore = true;
        if (selfCtrl) {
          const rect = selfCtrl.getBoundingClientRect();
          insertBefore = point.x < rect.left + rect.width / 2;
        }
        onDrop(insertBefore);
      }}
      controllerRef={(ctrl: BoxController) => {
        selfCtrl = ctrl;
        onControllerReady(ctrl, win.instanceKey);

        // Reactively apply the active style from the real active field on
        // TaskWindow. v1's active task button (.pressed) is a BACKGROUND fill
        // only — no border change (css/cb-taskbar.css:172). The border is owned
        // solely by the attention effect below.
        createEffect(() => {
          const current = windows().find((w) => w.instanceKey === win.instanceKey);
          const active = current?.active ?? win.active;
          ctrl.setStyle("backgroundColor", active ? "rgb(var(--c-accent) / 0.18)" : "");
          ctrl.setAttribute("data-active", active ? "" : null);
        });

        // Minimized opacity (v1: .min → opacity 0.7).
        createEffect(() => {
          const current = windows().find((w) => w.instanceKey === win.instanceKey);
          const minimized = current?.minimized ?? win.minimized;
          ctrl.setStyle("opacity", minimized ? "0.7" : "");
          ctrl.setAttribute("data-min", minimized ? "" : null);
        });

        // Attention pulse (v1: cb-task-attention 1.4s + static border 0.85).
        createEffect(() => {
          const current = windows().find((w) => w.instanceKey === win.instanceKey);
          const attention = current?.attention ?? win.attention;
          ctrl.setStyle("animation", attention ? TASK_ATTENTION_ANIMATION : "");
          ctrl.setStyle("borderColor", attention ? TASK_ATTENTION_BORDER : "");
          ctrl.setAttribute("data-attention", attention ? "" : null);
        });
      }}
    >
      {glyphChild}
      <Text style={taskLabelStyle} data-task-label="">{label}</Text>
    </Box>
  );
}
