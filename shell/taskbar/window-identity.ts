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
 * The control id the renderer realizes on a task button.
 *
 * Keyed on the window's FRAME identity, not its content id: the window-effects
 * host looks a minimize target up as `yore-task-button-<frame id>`, because a
 * renderer only ever knows a window by the frame it mounted. Since Window
 * became its own content root those two ids differ by one, and keying this on
 * `win.id` silently gave every window a null minimize target — no genie, just
 * an instant minimize.
 */
export function taskButtonControlId(win: Window): string {
  return `yore-task-button-${windowSystem(win).frameId()}`;
}
