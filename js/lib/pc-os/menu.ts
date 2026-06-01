// pc-os/menu — imperative menu API exposed to app compartments via the SES
// module map. The thin curated facade over the host menu engine
// (js/lib/pc-ui-dom/menu-host.ts openMenuAt). Apps open menus from event
// handlers: an onContextMenu handler calls openContextMenu(x, y, items); a
// toolbar dropdown calls openMenu({...}).
//
// OWNER (spec §"Popup lifecycle" ownership rules): a menu opened from an app's
// event handler is owned by that app's CURRENTLY-FOCUSED window — so it cascades
// closed when that window loses focus / closes / the app quits. We read the
// focused window from the window-manager (host-side); apps never manage it.
//
// Host-instantiated (shared into the compartment via module-map.ts). The `items`
// carry the app's onClick callbacks; the host calls them when a row is chosen —
// they run in the app's context, like any projected event handler.
import { openMenuAt, type MenuItem } from "/js/lib/pc-ui-dom/menu-host.ts";
import { activeWindow } from "/js/system/window-manager/index.ts";

export type { MenuItem } from "/js/lib/pc-ui-dom/menu-host.ts";

export interface OpenMenuArgs {
  x: number;
  y: number;
  items: MenuItem[];
  onClose?: () => void;
}

function ownerKey(): string | null {
  return activeWindow()?.instanceKey ?? null;
}

// Open a menu (e.g. a toolbar dropdown) at a viewport point. Returns a handle to
// close it; the registry also closes it on Esc / click-outside / focus changes.
export function openMenu(args: OpenMenuArgs): { close: () => void } {
  return openMenuAt({ ...args, kind: "menu", ownerWindow: ownerKey() });
}

// Open a context menu at a viewport point (typically from an onContextMenu
// handler's e.x / e.y).
export function openContextMenu(x: number, y: number, items: MenuItem[]): { close: () => void } {
  return openMenuAt({ x, y, items, kind: "contextmenu", ownerWindow: ownerKey() });
}
