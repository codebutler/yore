import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/window-system.ts";
import { isMobile } from "../../environment/internal/mobile.ts";

/**
 * Whether a sheet may attach to `win`: mounted, visible, not minimized, on its
 * desktop (not closed by the window system — a window running Unload is still
 * on its desktop), on the current workspace, and not in mobile phone layout.
 * Unreachable parents degrade to a centered screen modal.
 */
export function sheetIsReachableOn(win: Window): boolean {
  if (isMobile()) return false;
  return (
    win.lifecycle === "mounted" &&
    win.isVisible() &&
    !win.isMinimized() &&
    // On its desktop, not merely not closed: a window whose Unload is running
    // is closed and still a parent ("Save changes?" in its Unload).
    windowSystem(win).onDesktop() &&
    windowSystem(win).isOnCurrentWorkspace()
  );
}

/**
 * Resolves a dialog presentation request (`sheet`/`modal` with an optional
 * `owner`) into the mount presentation option: `{ sheet: owner }` when a sheet
 * is requested and `owner` is reachable, `{ modal: true }` when a sheet or
 * modal is requested otherwise, or `{}` for a plain window.
 */
export function resolveDialogMountPresentation(options: {
  sheet?: boolean;
  modal?: boolean;
  owner?: Window | null;
}): { sheet?: Window; modal?: true } {
  if (options.sheet && options.owner && sheetIsReachableOn(options.owner)) {
    return { sheet: options.owner };
  }
  if (options.sheet || options.modal) {
    return { modal: true };
  }
  return {};
}
