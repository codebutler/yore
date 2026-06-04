// Menu host — the DOM entry point bound into domPlatform.menu. It opens a
// data-driven menu (context menu, app-toolbar dropdown, tray menu) by pairing
// the agnostic MenuController (flyout stack + open/close cascade + select
// ordering — js/runtime/chrome-host/menu-controller.ts) with the DOM MenuSurface
// (rendering + placement + safe-zone + row/keyboard wiring + popup registry —
// ./menu-surface.tsx). One surface + one controller session per openMenuAt call.
//
// The pc-os/menu imperative facade and the declarative Menu/ContextMenu widgets
// both reach this through activePlatform().menu.
import { openMenu } from "/js/runtime/chrome-host/menu-controller.ts";
import { createDomMenuSurface } from "./menu-surface.tsx";
import type { OpenMenuOpts } from "/js/platform/contract/dialog.ts";

// Re-export the canonical menu-row union for one-stop host imports.
export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";

/**
 * Open a menu at viewport point (x, y). Returns a handle to close it
 * programmatically; the popup-registry also closes it on Esc / click-outside /
 * the owner window closing. Keyboard nav (ArrowUp/Down/Home/End/Enter/Space/
 * Escape/Tab/ArrowRight/ArrowLeft/typeahead) + submenu flyouts (hover-grace,
 * pointerdown, safe-zone) are wired by the surface; the cascade ordering is the
 * controller's.
 */
export function openMenuAt(opts: OpenMenuOpts): { close: () => void } {
  const surface = createDomMenuSurface(opts.onClose);
  const session = openMenu(surface, opts.items, opts.x, opts.y, opts.kind, opts.ownerWindow ?? null);
  return { close: () => session.close() };
}
