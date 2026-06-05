// Menu opener — the agnostic js/runtime entry point. It opens a data-driven menu
// (context menu, app-toolbar dropdown, tray menu) by pairing the MenuController
// (flyout stack + open/close cascade + select ordering —
// js/runtime/chrome-host/menu-controller.ts) with the MenuSurface (rendering +
// placement + safe-zone + row/keyboard wiring + popup registry —
// ./menu-surface.tsx). One surface + one controller session per openMenuAt call.
//
// The pc-os/menu imperative facade and the declarative Menu/ContextMenu widgets
// both reach this directly (capabilities/menu.ts imports openMenuAt) — it is NOT
// a platform service; it composes the renderer's mountInBody + inert specs.
import { openMenu } from "/js/runtime/chrome-host/menu-controller.ts";
import { createMenuSurface } from "./menu-surface.tsx";
import type { MenuEntry } from "/js/ui/widgets/menu.tsx";
import type { PopupKind } from "/js/runtime/boot/popup-registry.ts";

// Re-export the canonical menu-row union for one-stop host imports.
export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";

/**
 * Options for {@link openMenuAt} — the inert vocabulary the pc-os/menu facade +
 * the declarative Menu/ContextMenu widgets pass to open a data-driven menu.
 */
export interface OpenMenuOpts {
  x: number;
  y: number;
  items: MenuEntry[];
  /** "contextmenu" (default) | "menu" — drives Esc precedence in the registry. */
  kind?: PopupKind;
  /** Owning window instanceKey (window-close/app-quit cascade); null = system. */
  ownerWindow?: string | null;
  onClose?: () => void;
}

/**
 * Open a menu at viewport point (x, y). Returns a handle to close it
 * programmatically; the popup-registry also closes it on Esc / click-outside /
 * the owner window closing. Keyboard nav (ArrowUp/Down/Home/End/Enter/Space/
 * Escape/Tab/ArrowRight/ArrowLeft/typeahead) + submenu flyouts (hover-grace,
 * pointerdown, safe-zone) are wired by the surface; the cascade ordering is the
 * controller's.
 */
export function openMenuAt(opts: OpenMenuOpts): { close: () => void } {
  const surface = createMenuSurface(opts.onClose);
  const session = openMenu(surface, opts.items, opts.x, opts.y, opts.kind, opts.ownerWindow ?? null);
  return { close: () => session.close() };
}
