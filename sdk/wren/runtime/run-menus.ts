// Wrench run-time menus (F6) — pure, no DOM. A form's Menu Editor items as
// the toolkit's Menu objects, built afresh each time the form loads: `root`
// holds the titlebar's items (it is never shown itself), `byId` names each
// designed item by its designer id (what the form's getters and the
// handlers route by). The Menu is the live state: code changes an item
// (text, checked, a submenu's items) and the next open shows it; runtime.ts
// wires each designed item's Click to its named handler.

import { Menu } from "../../gui/toolkit.ts";
import type { FormDoc, MenuItemSpec } from "./form-model.ts";
import { menuChildren } from "./menu-model.ts";

/** One loaded form's menus. */
export interface FormMenus {
  /** The titlebar menu: its items are the Menu Editor's top level. */
  readonly root: Menu;
  /** Each designed item, by its designer id. */
  readonly byId: ReadonlyMap<string, Menu>;
  /** The Menu Editor's item each Menu was built from. */
  readonly specOf: ReadonlyMap<Menu, MenuItemSpec>;
}

/** The form's Menu Editor items as Menus, placed as the editor placed them. */
export function buildFormMenus(doc: FormDoc): FormMenus {
  const root = new Menu();
  const byId = new Map<string, Menu>();
  const specOf = new Map<Menu, MenuItemSpec>();
  const walk = (parent: string | null, into: Menu) => {
    for (const spec of menuChildren(doc.menus, parent)) {
      const item = spec.separator
        ? new Menu().separator()
        : new Menu(spec.text)
            .checked(spec.checked)
            .enabled(spec.enabled)
            .visible(spec.visible)
            .shortcut(spec.shortcut)
            .tag(spec.tag);
      into.add(item);
      byId.set(spec.id, item);
      specOf.set(item, spec);
      if (!spec.separator) walk(spec.id, item);
    }
  };
  walk(null, root);
  return { root, byId, specOf };
}

/** The method a click on the item `spec` designed runs on its form, or null. */
export function menuMethod(
  spec: MenuItemSpec,
  handlers: ReadonlyMap<string, number>,
): string | null {
  if (spec.separator || !spec.handler) return null;
  return handlers.has(spec.handler) ? spec.handler : null;
}
