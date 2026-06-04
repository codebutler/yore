// Dialog + menu host contracts — the popup mechanics a platform target provides.
//
// The pc-os/dialog + pc-os/menu facades (compartment-facing) delegate to the
// active platform's implementation of these. The DOM impl is
// js/platform/dom/dialog/. Type-only (DOM-banned at the value level).
//
// The param types currently live with the DOM impl (DialogConfig/OpenMenuOpts) or
// in the shared scene vocabulary (MenuEntry, js/ui); they are re-exported here so
// consumers import them from the contract. (Hoisting the impl-co-located ones into
// this file is a follow-up cleanup — they are target-agnostic data shapes.)
import type { DialogConfig } from "/js/platform/dom/dialog/dialog-host.tsx";
import type { OpenMenuOpts } from "/js/platform/dom/dialog/menu-host.tsx";

export type { DialogConfig, DialogButton, DialogButtonVariant } from "/js/platform/dom/dialog/dialog-host.tsx";
export type { OpenMenuOpts } from "/js/platform/dom/dialog/menu-host.tsx";
export type { MenuEntry, MenuItem, MenuHeader, MenuSeparator } from "/js/ui/widgets/menu.tsx";

/** Modal/sheet dialogs. Resolves to the chosen button value / cancel value. */
export interface DialogHost {
  openDialog(cfg: DialogConfig): Promise<unknown>;
}

/** Menus / context menus / flyouts opened at a point. Returns a close handle. */
export interface MenuHost {
  openMenuAt(opts: OpenMenuOpts): { close: () => void };
}
