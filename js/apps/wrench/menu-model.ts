// Wrench menu model (F6) — pure, bun-tested, no DOM/VFS at load.
//
// A form's titlebar menu is a FLAT list of MenuItemSpec (form-model.ts owns
// the type and its serialization), like the controls: an item's `parent` is
// the item whose submenu it is in, and siblings keep the list's order. The
// file and the shared YoreLink document hold the same flat list, so a peer
// reordering one submenu and a peer renaming an item elsewhere never write
// the same value. Every operation here is `(doc, …) => doc` with the control
// edits' identity rule: an item the operation did not touch is the SAME
// object, so the Menu Editor's Tree keeps its rows.
//
// Names are code names, unique across the project like controls' (a project
// is one Wren module). A new item's name follows its text — "Open" under
// "File" is `FileOpen` — until the user renames it; a separator has no name
// and is not an object code can reach.
//
// Shortcuts are plain text ("Ctrl+S", "F5", "Ctrl+Shift+Z") validated and
// normalized here, and matched against the toolkit's key stroke values.

import {
  HANDLER_RE,
  menuParents,
  validateName,
  type FormDoc,
  type MenuItemSpec,
  type ProjectNames,
} from "./form-model.ts";

export function newMenuId(): string {
  return "mn_" + Math.random().toString(36).slice(2, 10);
}

/** The items of `parent`'s submenu (null = the top level), in order. */
export function menuChildren(
  menus: readonly MenuItemSpec[],
  parent: string | null,
): MenuItemSpec[] {
  const up = menuParents(menus);
  return menus.filter((m) => (up.get(m.id) ?? null) === parent);
}

/** One item and its submenu, for anything that draws the menu as a tree. */
export interface MenuNode {
  readonly item: MenuItemSpec;
  readonly children: readonly MenuNode[];
}

export function menuTree(menus: readonly MenuItemSpec[]): MenuNode[] {
  const up = menuParents(menus);
  const build = (parent: string | null): MenuNode[] =>
    menus
      .filter((m) => (up.get(m.id) ?? null) === parent)
      .map((item) => ({ item, children: item.separator ? [] : build(item.id) }));
  return build(null);
}

/** Where an item sits: its parent's id (null = the top level) and index. */
export interface MenuPlace {
  readonly item: MenuItemSpec;
  readonly parent: string | null;
  readonly index: number;
  readonly siblings: readonly MenuItemSpec[];
}

export function findMenu(menus: readonly MenuItemSpec[], id: string): MenuPlace | null {
  const item = menus.find((m) => m.id === id);
  if (!item) return null;
  const parent = menuParents(menus).get(id) ?? null;
  const siblings = menuChildren(menus, parent);
  return { item, parent, index: siblings.indexOf(item), siblings };
}

export function menuById(doc: FormDoc, id: string): MenuItemSpec | undefined {
  return doc.menus.find((m) => m.id === id);
}

/** The named items (separators are not objects). */
export function namedMenus(menus: readonly MenuItemSpec[]): MenuItemSpec[] {
  return menus.filter((m) => !m.separator);
}

/** The ids given plus every item in their submenus, at any depth. */
export function menuWithDescendants(
  menus: readonly MenuItemSpec[],
  ids: Iterable<string>,
): Set<string> {
  const up = menuParents(menus);
  const wanted = new Set(ids);
  const out = new Set<string>();
  for (const m of menus)
    for (let at: string | null = m.id; at !== null; at = up.get(at) ?? null)
      if (wanted.has(at)) {
        out.add(m.id);
        break;
      }
  return out;
}

// ── List surgery (identity-retaining) ─────────────────────────────────────

/** `list` with `item` placed at `index` among `parent`'s other items. */
function placeAmong(
  list: readonly MenuItemSpec[],
  item: MenuItemSpec,
  parent: string | null,
  index: number,
): MenuItemSpec[] {
  const rest = list.filter((m) => m.id !== item.id);
  const siblings = menuChildren(rest, parent);
  const at = Math.max(0, Math.min(siblings.length, Math.trunc(index)));
  // Before the sibling now at `at`; else after the last sibling's submenu
  // (or the owner's own place), so the list reads depth first.
  const after = (id: string) => {
    const inside = menuWithDescendants(rest, [id]);
    let last = rest.findIndex((m) => m.id === id);
    rest.forEach((m, i) => {
      if (inside.has(m.id)) last = Math.max(last, i);
    });
    return last + 1;
  };
  const pivot =
    at < siblings.length
      ? rest.indexOf(siblings[at]!)
      : siblings.length
        ? after(siblings[siblings.length - 1]!.id)
        : parent === null
          ? rest.length
          : rest.findIndex((m) => m.id === parent) + 1;
  return [...rest.slice(0, pivot), item, ...rest.slice(pivot)];
}

function withParent(item: MenuItemSpec, parent: string | null): MenuItemSpec {
  if ((item.parent ?? null) === parent) return item;
  const { parent: _was, ...rest } = item;
  return parent === null ? rest : { ...rest, parent };
}

function withMenus(doc: FormDoc, menus: readonly MenuItemSpec[]): FormDoc {
  if (menus.length === doc.menus.length && menus.every((m, i) => m === doc.menus[i])) return doc;
  return { ...doc, menus };
}

// ── Naming ────────────────────────────────────────────────────────────────

/** Text's words as one PascalCase identifier part: "&Save As…" →
 *  "SaveAs". Empty when the text has no letters or digits. */
export function textWord(text: string): string {
  const words = text
    .replace(/&/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const word = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
  return /^[0-9]/.test(word) ? `Item${word}` : word;
}

/** The name an item's text suggests: top-level "File" → `File`; "Open"
 *  under an item named `File` → `FileOpen`. Text with no letters is
 *  `Item`. */
export function suggestedMenuName(text: string, parentName: string | null): string {
  const word = textWord(text) || "Item";
  return parentName ? `${parentName}${word}` : word;
}

/** A readable reason the name cannot name a menu item, or null. Checked
 *  against the form's name, its controls, its other menu items, and the
 *  names the rest of the project uses. */
export function validateMenuName(
  doc: FormDoc,
  id: string | null,
  name: string,
  reserved?: ReadonlySet<string>,
  elsewhere: ProjectNames = new Map(),
): string | null {
  const ownMenus = new Map(elsewhere);
  for (const m of namedMenus(doc.menus))
    if (m.id !== id) ownMenus.set(m.name, `a menu item on ${doc.form.name}`);
  return validateName(name, doc.controls, null, doc.form.name, reserved, ownMenus);
}

/** `base`, else `base2`, `base3`… — the first name nothing uses. */
export function freeMenuName(
  doc: FormDoc,
  base: string,
  reserved?: ReadonlySet<string>,
  elsewhere?: ProjectNames,
  self: string | null = null,
): string {
  const ok = (name: string) => validateMenuName(doc, self, name, reserved, elsewhere) === null;
  if (ok(base)) return base;
  for (let n = 2; ; n++) if (ok(`${base}${n}`)) return `${base}${n}`;
}

// ── Edits ─────────────────────────────────────────────────────────────────

export interface AddMenuOptions {
  /** The item to add under (null = the top level). */
  readonly parent: string | null;
  /** Among the parent's children; past the end = last. */
  readonly index: number;
  readonly separator?: boolean;
  readonly text?: string;
  readonly id?: string;
  readonly reserved?: ReadonlySet<string>;
  readonly elsewhere?: ProjectNames;
}

export const NEW_ITEM_TEXT = "New Item";

export function addMenuItem(
  doc: FormDoc,
  options: AddMenuOptions,
): { doc: FormDoc; item: MenuItemSpec } {
  const parent = options.parent === null ? null : (menuById(doc, options.parent) ?? null);
  if (options.parent !== null && (!parent || parent.separator))
    throw new Error("A separator cannot hold menu items.");
  const id = options.id ?? newMenuId();
  const text = options.separator ? "" : (options.text ?? NEW_ITEM_TEXT);
  const name = options.separator
    ? ""
    : freeMenuName(
        doc,
        suggestedMenuName(text, parent?.name ?? null),
        options.reserved,
        options.elsewhere,
      );
  const item: MenuItemSpec = {
    id,
    ...(parent ? { parent: parent.id } : {}),
    name,
    text,
    checked: false,
    enabled: true,
    visible: true,
    shortcut: null,
    handler: null,
    tag: "",
    separator: options.separator === true,
  };
  return {
    doc: withMenus(doc, placeAmong(doc.menus, item, parent?.id ?? null, options.index)),
    item,
  };
}

/** Deleting an item deletes its submenu. */
export function deleteMenuItems(doc: FormDoc, ids: readonly string[]): FormDoc {
  const gone = menuWithDescendants(doc.menus, ids);
  return withMenus(
    doc,
    doc.menus.filter((m) => !gone.has(m.id)),
  );
}

/** Move an item (with its submenu) to `index` among `parent`'s children, the
 *  index counted with the item already taken out. Refused (the document comes
 *  back unchanged) into itself, its own submenu, or a separator. */
export function moveMenuItem(
  doc: FormDoc,
  id: string,
  parent: string | null,
  index: number,
): FormDoc {
  const from = findMenu(doc.menus, id);
  if (!from) return doc;
  if (parent !== null) {
    const target = menuById(doc, parent);
    if (!target || target.separator || menuWithDescendants(doc.menus, [id]).has(parent))
      return doc;
  }
  const rest = doc.menus.filter((m) => m.id !== id);
  const at = Math.max(0, Math.min(menuChildren(rest, parent).length, Math.trunc(index)));
  if (from.parent === parent && from.index === at) return doc;
  return withMenus(doc, placeAmong(doc.menus, withParent(from.item, parent), parent, at));
}

export type MenuStep = "up" | "down" | "indent" | "outdent";

/** Where a Move Up / Move Down / Indent / Outdent puts the item, or null when
 *  it cannot go that way. Indent makes it the last item of the submenu of the
 *  item above it; Outdent puts it just after its parent. */
export function stepTarget(
  doc: FormDoc,
  id: string,
  step: MenuStep,
): { parent: string | null; index: number } | null {
  const place = findMenu(doc.menus, id);
  if (!place) return null;
  switch (step) {
    case "up":
      return place.index > 0 ? { parent: place.parent, index: place.index - 1 } : null;
    case "down":
      return place.index < place.siblings.length - 1
        ? { parent: place.parent, index: place.index + 1 }
        : null;
    case "indent": {
      const above = place.siblings[place.index - 1];
      if (!above || above.separator) return null;
      return { parent: above.id, index: menuChildren(doc.menus, above.id).length };
    }
    case "outdent": {
      if (place.parent === null) return null;
      const up = findMenu(doc.menus, place.parent)!;
      return { parent: up.parent, index: up.index + 1 };
    }
  }
}

export function stepMenuItem(doc: FormDoc, id: string, step: MenuStep): FormDoc {
  const target = stepTarget(doc, id, step);
  return target ? moveMenuItem(doc, id, target.parent, target.index) : doc;
}

export type MenuPropKey =
  | "name"
  | "text"
  | "checked"
  | "enabled"
  | "visible"
  | "shortcut"
  | "handler"
  | "tag";

export const MENU_PROP_KEYS: readonly MenuPropKey[] = [
  "name",
  "text",
  "checked",
  "enabled",
  "visible",
  "shortcut",
  "handler",
  "tag",
];

export interface MenuPropContext {
  readonly reserved?: ReadonlySet<string>;
  readonly elsewhere?: ProjectNames;
}

/** Set one property. Throws with a readable reason when the value is
 *  refused. Changing the text of an item whose name still follows its
 *  text (the suggested name) renames it too, as far as the new name is
 *  free. */
export function setMenuProp(
  doc: FormDoc,
  id: string,
  key: MenuPropKey,
  value: string | boolean | null,
  context: MenuPropContext = {},
): FormDoc {
  const place = findMenu(doc.menus, id);
  if (!place) return doc;
  const item = place.item;
  if (item.separator) throw new Error("A separator has no properties.");
  const text = value === null ? "" : String(value);
  let change: Partial<MenuItemSpec>;
  switch (key) {
    case "name": {
      if (text === item.name) return doc;
      const reason = validateMenuName(doc, id, text, context.reserved, context.elsewhere);
      if (reason) throw new Error(reason);
      change = { name: text };
      break;
    }
    case "text": {
      change = { text };
      const parentName = place.parent ? (menuById(doc, place.parent)?.name ?? null) : null;
      const suggested = suggestedMenuName(item.text, parentName);
      const followed =
        item.name.startsWith(suggested) && /^[0-9]*$/.test(item.name.slice(suggested.length));
      if (followed) {
        const name = freeMenuName(
          doc,
          suggestedMenuName(text, parentName),
          context.reserved,
          context.elsewhere,
          id,
        );
        if (name !== item.name) change = { text, name };
      }
      break;
    }
    case "checked":
    case "enabled":
    case "visible":
      change = { [key]: value === true || value === "true" };
      break;
    case "shortcut":
      change = { shortcut: text.trim() ? parseShortcut(text) : null };
      break;
    case "handler": {
      const handler = text.trim();
      if (handler && !HANDLER_RE.test(handler))
        throw new Error(`"${handler}" is not a method name: letters, digits and underscores.`);
      change = { handler: handler || null };
      break;
    }
    case "tag":
      change = { tag: text };
      break;
  }
  const next = { ...item, ...change };
  if (MENU_PROP_KEYS.every((k) => next[k] === item[k])) return doc;
  return withMenus(
    doc,
    doc.menus.map((m) => (m.id === id ? next : m)),
  );
}

/** Every shortcut the form's items use → the item, first one wins. Hidden
 *  and disabled items are included: whether one may fire is a run-time
 *  question. */
export function shortcutsOf(menus: readonly MenuItemSpec[]): Map<string, MenuItemSpec> {
  const out = new Map<string, MenuItemSpec>();
  for (const m of namedMenus(menus)) if (m.shortcut && !out.has(m.shortcut)) out.set(m.shortcut, m);
  return out;
}

// ── Shortcuts ─────────────────────────────────────────────────────────────

const MODIFIERS = ["Ctrl", "Alt", "Shift"] as const;
type Modifier = (typeof MODIFIERS)[number];

const NAMED_KEYS: Readonly<Record<string, string>> = {
  del: "Delete",
  delete: "Delete",
  ins: "Insert",
  insert: "Insert",
  backspace: "Backspace",
  bksp: "Backspace",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pgup: "PageUp",
  pagedown: "PageDown",
  pgdn: "PageDown",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  space: "Space",
  enter: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
};

function keyOf(part: string): string | null {
  if (/^[a-z0-9]$/i.test(part)) return part.toUpperCase();
  const f = /^f([0-9]{1,2})$/i.exec(part);
  if (f && Number(f[1]) >= 1 && Number(f[1]) <= 24) return `F${Number(f[1])}`;
  return NAMED_KEYS[part.toLowerCase()] ?? null;
}

/** Normalize a shortcut ("ctrl+shift+s" → "Ctrl+Shift+S"). Throws with the
 *  reason when it is not one. A function key may stand alone; anything else
 *  needs Ctrl or Alt, so a shortcut never takes a key the running form's
 *  text boxes and buttons need. */
export function parseShortcut(text: string): string {
  const parts = text
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  // "Ctrl++" is not supported: a plus is not a key here.
  if (!parts.length) throw new Error("Type a shortcut like Ctrl+S or F5.");
  const mods = new Set<Modifier>();
  let key: string | null = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    const mod: Modifier | null =
      lower === "ctrl" || lower === "control" || lower === "cmd" || lower === "command"
        ? "Ctrl"
        : lower === "alt" || lower === "option"
          ? "Alt"
          : lower === "shift"
            ? "Shift"
            : null;
    if (mod) {
      mods.add(mod);
      continue;
    }
    if (key !== null) throw new Error(`"${text}" names two keys; a shortcut has one.`);
    key = keyOf(part);
    if (key === null) throw new Error(`"${part}" is not a key Wrench knows.`);
  }
  if (key === null) throw new Error(`"${text}" has no key, only modifiers.`);
  if (!/^F[0-9]+$/.test(key) && !mods.has("Ctrl") && !mods.has("Alt"))
    throw new Error(`${key} needs Ctrl or Alt: on its own it belongs to the form's controls.`);
  return [...MODIFIERS.filter((m) => mods.has(m)), key].join("+");
}

/** A key stroke as the toolkit reports it. */
export interface ShortcutStroke {
  readonly key: string;
  readonly code: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  " ": "Space",
};

/** The stroke as a normalized shortcut ("Ctrl+S"), or null when it could not
 *  be one. Ctrl is Ctrl or ⌘; letters and digits come from the physical key
 *  so Alt's and Shift's characters still match. */
export function strokeShortcut(stroke: ShortcutStroke): string | null {
  let key: string | null = null;
  const letter = /^Key([A-Z])$/.exec(stroke.code) ?? /^Digit([0-9])$/.exec(stroke.code);
  if (letter) key = letter[1]!;
  else key = keyOf(KEY_NAMES[stroke.key] ?? stroke.key);
  if (key === null) return null;
  const mods = [
    stroke.ctrl || stroke.meta ? "Ctrl" : null,
    stroke.alt ? "Alt" : null,
    stroke.shift ? "Shift" : null,
  ].filter(Boolean);
  return [...mods, key].join("+");
}
