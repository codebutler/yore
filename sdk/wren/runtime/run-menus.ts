// Wrench run-time menus (F6) — pure, bun-tested, no DOM. The live state of
// every menu item of one Run: the Menu Editor's items (seeded from each form)
// and the ones code makes with `Menu.new(text)`. runtime.ts builds each
// form's titlebar menu and every `popup` from it when it opens, so a change
// code makes (text, checked, enabled, visible, a submenu's items) shows the
// next time the menu opens.
//
// Items are shared by id with the Wren side (prelude.ts's Menu class keeps
// only the id and an optional click closure). An item sits in at most one
// place: a form's top level, or one item's submenu; adding it elsewhere
// moves it. What a click runs is the caller's business (`onClick`).

import type { MenuItem } from "../../sdk/gui/menu.ts";
import type { FormDoc, MenuItemSpec } from "./form-model.ts";
import { menuChildren, parseShortcut, strokeShortcut, type ShortcutStroke } from "./menu-model.ts";
import { findClass, handlersFor, type Outline } from "./code-model.ts";
import { eventObjects } from "./prelude.ts";
import { implement, type Instance } from "../wren/bindings/define.ts";
import { Menu } from "./model/menu.ts";

export type RunMenuKey = "text" | "checked" | "enabled" | "visible" | "shortcut" | "tag";

export interface RunMenu {
  readonly id: string;
  /** Its code name; null for an item code made. */
  readonly name: string | null;
  /** The form whose Menu Editor made it (its handlers are on that form's
   *  class); null for an item code made. */
  readonly formId: string | null;
  readonly separator: boolean;
  /** The Handler property: the method that handles Click instead of
   *  `<Name>_Click`. */
  readonly handler: string | null;
  text: string;
  checked: boolean;
  enabled: boolean;
  visible: boolean;
  shortcut: string | null;
  tag: string;
  /** Where it sits: an item's id, `top:<formId>`, or null (nowhere yet). */
  place: string | null;
  /** Its submenu's items, in order. */
  children: string[];
}

const topKey = (formId: string) => `top:${formId}`;

export interface RunMenus {
  /** A form's titlebar items (visible or not), in order. */
  top(formId: string): readonly string[];
  item(id: string): RunMenu | undefined;
  /** `Menu.new(text)`: a new item, placed nowhere. */
  create(text: string): string;
  get(id: string, key: RunMenuKey): string | boolean | null;
  /** Assign a property; throws with the reason when the value is refused. */
  set(id: string, key: RunMenuKey, value: unknown): void;
  /** An item's submenu, as ids. */
  items(id: string): string[];
  /** Put `child` in `parent`'s submenu at `index` (null = last), taking it
   *  from wherever it was. */
  add(parent: string, child: string, index: number | null): void;
  remove(parent: string, child: string): void;
  clear(parent: string): void;
  /** A form unloaded: its items go back to how the Menu Editor left them. */
  reset(formId: string): void;
  /** The item a key stroke clicks on this form's titlebar menu — one that is
   *  enabled and visible, in a submenu that is too — or null. */
  shortcutTarget(formId: string, stroke: ShortcutStroke): RunMenu | null;
  /** Menu rows for `ids`: hidden items left out, separators tidied (none
   *  first, last or twice in a row), a submenu wherever an item has visible
   *  items of its own. */
  rows(ids: readonly string[], onClick: (item: RunMenu) => void): MenuItem[];
}

function seed(formId: string, spec: MenuItemSpec): RunMenu {
  return {
    id: spec.id,
    name: spec.separator ? null : spec.name,
    formId,
    separator: spec.separator,
    handler: spec.handler,
    text: spec.text,
    checked: spec.checked,
    enabled: spec.enabled,
    visible: spec.visible,
    shortcut: spec.shortcut,
    tag: spec.tag,
    place: null,
    children: [],
  };
}

export function createRunMenus(forms: readonly { id: string; doc: FormDoc }[]): RunMenus {
  const items = new Map<string, RunMenu>();
  const tops = new Map<string, string[]>();
  let serial = 0;

  function seedForm(formId: string, menus: readonly MenuItemSpec[]): void {
    const walk = (parent: string | null, into: string[], place: string) => {
      for (const spec of menuChildren(menus, parent)) {
        const item = seed(formId, spec);
        item.place = place;
        items.set(item.id, item);
        into.push(item.id);
        if (!spec.separator) walk(spec.id, item.children, item.id);
      }
    };
    const top: string[] = [];
    walk(null, top, topKey(formId));
    tops.set(formId, top);
  }
  for (const f of forms) seedForm(f.id, f.doc.menus);

  function must(id: string): RunMenu {
    const item = items.get(id);
    if (!item) throw new Error("That menu item is not in the running program.");
    return item;
  }
  const label = (item: RunMenu) => item.name ?? `Menu "${item.text}"`;

  function detach(item: RunMenu): void {
    if (item.place === null) return;
    const list = item.place.startsWith("top:")
      ? tops.get(item.place.slice(4))
      : items.get(item.place)?.children;
    if (list) {
      const at = list.indexOf(item.id);
      if (at >= 0) list.splice(at, 1);
    }
    item.place = null;
  }

  /** Whether `id` is `ancestor` or inside its submenu. */
  function within(id: string, ancestor: string): boolean {
    for (
      let at: string | null = id;
      at && !at.startsWith("top:");
      at = items.get(at)?.place ?? null
    )
      if (at === ancestor) return true;
    return false;
  }

  function reachable(item: RunMenu, formId: string): boolean {
    for (let at: RunMenu | undefined = item; at; ) {
      if (!at.visible || !at.enabled) return false;
      if (at.place === topKey(formId)) return true;
      if (!at.place || at.place.startsWith("top:")) return false;
      at = items.get(at.place);
    }
    return false;
  }

  return {
    top: (formId) => tops.get(formId) ?? [],
    item: (id) => items.get(id),
    create(text) {
      const id = `mc_${++serial}`;
      items.set(id, {
        id,
        name: null,
        formId: null,
        separator: false,
        handler: null,
        text,
        checked: false,
        enabled: true,
        visible: true,
        shortcut: null,
        tag: "",
        place: null,
        children: [],
      });
      return id;
    },
    get(id, key) {
      const item = must(id);
      return item[key];
    },
    set(id, key, value) {
      const item = must(id);
      if (item.separator) throw new Error("A separator has no properties.");
      switch (key) {
        case "checked":
        case "enabled":
        case "visible":
          if (typeof value !== "boolean")
            throw new Error(`${label(item)}.${key} takes true or false.`);
          item[key] = value;
          return;
        case "text":
          item.text = value == null ? "" : String(value);
          return;
        case "tag":
          item.tag = value == null ? "" : String(value);
          return;
        case "shortcut": {
          const text = value == null ? "" : String(value).trim();
          item.shortcut = text ? parseShortcut(text) : null;
          return;
        }
      }
    },
    items: (id) => [...must(id).children],
    add(parentId, childId, index) {
      const parent = must(parentId);
      const child = must(childId);
      if (parent.separator) throw new Error("A separator cannot hold menu items.");
      if (within(parentId, childId))
        throw new Error(`${label(child)} cannot go inside its own submenu.`);
      detach(child);
      const at =
        index === null || !Number.isFinite(index)
          ? parent.children.length
          : Math.max(0, Math.min(parent.children.length, Math.trunc(index)));
      parent.children.splice(at, 0, child.id);
      child.place = parent.id;
    },
    remove(parentId, childId) {
      const child = must(childId);
      if (child.place === must(parentId).id) detach(child);
    },
    clear(parentId) {
      const parent = must(parentId);
      // A copy: detach() edits the list.
      for (const id of parent.children.slice()) {
        const child = items.get(id);
        if (child) detach(child);
      }
    },
    reset(formId) {
      const doc = forms.find((f) => f.id === formId)?.doc;
      if (!doc) return;
      // Code-made items placed in this form's menus fall out; its own
      // items are made afresh (a Menu object in Wren keeps its id).
      // Copies: the loops change `items`.
      for (const item of Array.from(items.values()))
        if (
          item.place &&
          (item.place === topKey(formId) || items.get(item.place)?.formId === formId)
        )
          if (item.formId !== formId) detach(item);
      for (const item of Array.from(items.values()))
        if (item.formId === formId) items.delete(item.id);
      seedForm(formId, doc.menus);
    },
    shortcutTarget(formId, stroke) {
      const pressed = strokeShortcut(stroke);
      if (!pressed) return null;
      const search = (ids: readonly string[]): RunMenu | null => {
        for (const id of ids) {
          const item = items.get(id);
          if (!item || item.separator) continue;
          if (item.shortcut === pressed && reachable(item, formId)) return item;
          const inner = search(item.children);
          if (inner) return inner;
        }
        return null;
      };
      return search(tops.get(formId) ?? []);
    },
    rows(ids, onClick) {
      const build = (list: readonly string[]): MenuItem[] => {
        const out: MenuItem[] = [];
        for (const id of list) {
          const item = items.get(id);
          if (!item || !item.visible) continue;
          if (item.separator) {
            if (out.length && !out[out.length - 1]!.separator) out.push({ separator: true });
            continue;
          }
          const kids = item.children.filter((k) => items.get(k)?.visible);
          if (kids.length)
            out.push({
              label: item.text,
              disabled: !item.enabled,
              items: () => build(item.children),
            });
          else
            out.push({
              label: item.text,
              ...(item.checked ? { current: true } : {}),
              ...(item.enabled ? {} : { disabled: true }),
              ...(item.shortcut ? { shortcut: item.shortcut } : {}),
              action: () => onClick(item),
            });
        }
        while (out.length && out[out.length - 1]!.separator) out.pop();
        return out;
      };
      return build(ids);
    },
  };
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

/** The method a click on `item` runs (on `item.formId`'s form), or null. */
export function menuMethod(item: RunMenu, handlers: ReadonlyMap<string, number>): string | null {
  if (!item.name || !item.formId) return null;
  const method = item.handler ?? `${item.name}_Click`;
  return handlers.has(method) ? method : null;
}

/** Menu items' host instances over one Run's menus — the Menu descriptor's
 *  implementation (model/menu.ts), for runtime.ts and test-run.ts. One
 *  instance per item id, kept; `idOf` names an instance the program handed
 *  back (Menu.add(item), popup). */
export function menuHosts(menus: RunMenus) {
  const hosts = new Map<string, Instance<typeof Menu>>();
  const ids = new WeakMap<object, string>();
  function idOf(item: unknown): string {
    const id = ids.get(item as object);
    if (id === undefined) throw new Error("That menu item is not in the running program.");
    return id;
  }
  function host(id: string): Instance<typeof Menu> {
    let made = hosts.get(id);
    if (made) return made;
    const key = <K extends "text" | "checked" | "enabled" | "visible" | "shortcut">(k: K) => ({
      get: () => menus.get(id, k) as never,
      set: (value: unknown) => menus.set(id, k, value),
    });
    made = implement(Menu, {
      props: {
        text: key("text"),
        checked: key("checked"),
        enabled: key("enabled"),
        visible: key("visible"),
        shortcut: key("shortcut"),
        tagText_: { get: () => String(menus.get(id, "tag") ?? "") },
        items: { get: () => menus.items(id).map(host) },
      },
      methods: {
        add: ({ item, index }) => {
          menus.add(id, idOf(item), index ?? null);
          return item;
        },
        remove: ({ item }) => menus.remove(id, idOf(item)),
        clear: () => menus.clear(id),
      },
    });
    hosts.set(id, made);
    ids.set(made, id);
    return made;
  }
  return { host, idOf };
}
