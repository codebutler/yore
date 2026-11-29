import type { Window } from "../../sdk/gui/toolkit.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

export function taskButtonIdentity(win: Window): string {
  return String(win.id);
}

/**
 * Whether a window belongs on the desktop taskbar *and* the mobile
 * switcher. Membership is the same in both modes: pinned stickies,
 * tray-only windows, and utility dialogs stay off the list. The mobile
 * switcher is just a different chrome for the same set of leads.
 */
export function isTaskbarLead(win: Window): boolean {
  const state = windowSystem(win).frameState();
  if (!windowSystem(win).showsInTaskbar()) return false;
  if (state.closed || !windowSystem(win).isOnCurrentWorkspace()) return false;
  const group = windowSystem(win).group();
  return !group || windowSystem(win).isGroupLead();
}

/**
 * The control id the renderer realizes on a task button, keyed on the
 * window's FRAME identity (what tests and diagnostics name a window by).
 * Minimizing does not look it up: the button publishes itself as the
 * window's anchor (sdk/system/windows/internal/minimize-anchors.ts).
 */
export function taskButtonControlId(win: Window): string {
  return `yore-task-button-${String(windowSystem(win).frameId())}`;
}
