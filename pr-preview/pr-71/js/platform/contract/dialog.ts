// Dialog + menu host contracts — the popup mechanics a platform target provides.
//
// The pc-os/dialog + pc-os/menu facades (compartment-facing) delegate to the
// active platform's implementation of these. The DOM impl is
// js/platform/dom/dialog/. Type-only (DOM-banned at the value level).
//
// The payload types are DEFINED here (the contract owns its vocabulary); the DOM
// impl + popup-registry import them — the arrow points dom/runtime → contract.
// MenuEntry et al. are the inert scene vocabulary, so they live in js/ui and are
// re-exported here for one-stop contract imports. body is a WidgetTree (js/ui).
import type { WidgetTree } from "/js/ui/types.ts";
import type { MenuEntry } from "/js/ui/widgets/menu.tsx";

export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";

export type DialogButtonVariant = "default" | "primary";

export interface DialogButton {
  label: string;
  value: unknown;
  variant?: DialogButtonVariant;
}

export interface DialogConfig {
  title?: string;
  body: WidgetTree;
  /** Rendered left → right; the last is conventionally the primary. */
  buttons: DialogButton[];
  /** Resolved on × / Escape / scrim mousedown. */
  cancelValue: unknown;
  /** Resolved on Enter (defaults to the last button's value). */
  acceptValue?: unknown;
  width?: number;
  height?: number;
  /** Focus + select the first input/textarea in the body after mount. */
  initialFocus?: "input";
}

/** Popup-coordination taxonomy — drives Esc precedence + the open/close cascade. */
export type PopupKind =
  | "contextmenu"
  | "menu"
  | "menubutton"
  | "autocomplete"
  | "popover"
  | "tooltip"
  | "dialog";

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

// DialogHost is GONE: a dialog is an agnostic composition of the inert DialogWindow
// spec + the renderer's mountWindowHost + the DialogController session — see
// js/runtime/dialog/dialog-host.ts. DialogConfig/DialogButton stay here as the
// shared inert vocabulary the opener + the pc-os/dialog facade both reference.

/** Menus / context menus / flyouts opened at a point. Returns a close handle. */
export interface MenuHost {
  openMenuAt(opts: OpenMenuOpts): { close: () => void };
}
