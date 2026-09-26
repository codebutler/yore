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
import { findClass, handlersFor, type Outline } from "./code-model.ts";
import { eventObjects } from "./prelude.ts";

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

/** The handler a menu item's Click runs on its form, when one exists in the
 *  form's code: its Handler method, or `<Name>_Click`. Method name → the
 *  number of parameters it declares (the boot class's raise table). */
export function menuHandlers(doc: FormDoc, o: Outline): Map<string, number> {
  const out = new Map<string, number>();
  for (const [name, h] of handlersFor(o, doc.form.name, eventObjects([], doc.menus)))
    if (h.object !== "Form") out.set(name, h.member.params.length);
  const cls = findClass(o, doc.form.name);
  for (const m of doc.menus) {
    if (!m.handler) continue;
    const member = cls?.members.find((x) => x.kind === "method" && x.name === m.handler);
    if (member) out.set(member.name, member.params.length);
  }
  return out;
}

/** The method a click on the item `spec` designed runs on its form, or null. */
export function menuMethod(
  spec: MenuItemSpec,
  handlers: ReadonlyMap<string, number>,
): string | null {
  if (spec.separator || !spec.name) return null;
  const method = spec.handler ?? `${spec.name}_Click`;
  return handlers.has(method) ? method : null;
}
