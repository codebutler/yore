import { defined } from "../invariants.ts";
import { itemAt } from "../../std/array.ts";
// Wrench command model (Plan 4) — pure, bun-tested, no DOM/VFS at load.
//
// A form's commands are a FLAT list of CommandSpec (form-model.ts owns the
// type and its serialization), like the controls: a command's `parent` is
// the command whose submenu it is in, and siblings keep the list's order.
// The file and the shared YoreLink document hold the same flat list, so a
// peer reordering one submenu and a peer renaming a command elsewhere never
// write the same value. Every operation here is `(doc, …) => doc` with the
// control edits' identity rule: a command the operation did not touch is the
// SAME object, so the Commands editor's Tree keeps its rows.
//
// Names are code names, unique on their form like controls' (each is a
// getter on the form's run class) and what the form's toolbar, curated title
// list and popups refer to a command by, so deleting a command removes its
// name from all three and renaming one rewrites it in all three.
// A new command's name follows its text — "Open" under "File" is `fileOpen`
// — until the user renames it.
//
// Shortcuts are toolkit chords ("mod+s", "f5", "mod+shift+z"), what
// `Command.shortcut` takes: a designer types one the way a hint shows it
// ("Ctrl+S", "⌘S") and it is stored as its chord (command-shortcut.ts).

import {
  DEFAULT_FORM_TOOLBAR,
  HANDLER_RE,
  RESERVED_COMMAND_NAMES,
  reservedNameReason,
  validateControlName,
  type CommandSpec,
  type WindowDoc,
  type FormToolbarSpec,
  type PopupSpec,
} from "./form-model.ts";
import { COMMAND_BIND_KEYS } from "./names.ts";
import { formatShortcut } from "../../gui/shortcuts.ts";
import { checkShortcut, parseShortcut } from "./command-shortcut.ts";
import { commandChildren, commandParents } from "./command-tree.ts";

/** A submenu's commands, in order (command-tree.ts). */
export { commandChildren };

/** A stored shortcut's check, and the typed-to-chord reader
 *  (command-shortcut.ts). */
export { checkShortcut, parseShortcut };

export function newCommandId(): string {
  return "cm_" + Math.random().toString(36).slice(2, 10);
}

export function newPopupId(): string {
  return "pp_" + Math.random().toString(36).slice(2, 10);
}

/** One command and its submenu, for anything that draws the list as a tree. */
export interface CommandNode {
  readonly item: CommandSpec;
  readonly children: readonly CommandNode[];
}

export function commandTree(commands: readonly CommandSpec[]): CommandNode[] {
  const up = commandParents(commands);
  const build = (parent: string | null): CommandNode[] =>
    commands
      .filter((c) => (up.get(c.id) ?? null) === parent)
      .map((item) => ({ item, children: build(item.id) }));
  return build(null);
}

/** Where a command sits: its parent's id (null = the top level) and index. */
export interface CommandPlace {
  readonly item: CommandSpec;
  readonly parent: string | null;
  readonly index: number;
  readonly siblings: readonly CommandSpec[];
}

export function findCommand(commands: readonly CommandSpec[], id: string): CommandPlace | null {
  const item = commands.find((c) => c.id === id);
  if (!item) return null;
  const parent = commandParents(commands).get(id) ?? null;
  const siblings = commandChildren(commands, parent);
  return { item, parent, index: siblings.indexOf(item), siblings };
}

export function commandById(doc: WindowDoc, id: string): CommandSpec | undefined {
  return doc.commands.find((c) => c.id === id);
}

export function popupById(doc: WindowDoc, id: string): PopupSpec | undefined {
  return doc.popups.find((p) => p.id === id);
}

/** The ids given plus every command in their submenus, at any depth. */
export function commandWithDescendants(
  commands: readonly CommandSpec[],
  ids: Iterable<string>,
): Set<string> {
  const up = commandParents(commands);
  const wanted = new Set(ids);
  const out = new Set<string>();
  for (const c of commands)
    for (let at: string | null = c.id; at !== null; at = up.get(at) ?? null)
      if (wanted.has(at)) {
        out.add(c.id);
        break;
      }
  return out;
}

// ── List surgery (identity-retaining) ─────────────────────────────────────

/** `list` with `item` placed at `index` among `parent`'s other commands. */
function placeAmong(
  list: readonly CommandSpec[],
  item: CommandSpec,
  parent: string | null,
  index: number,
): CommandSpec[] {
  const rest = list.filter((c) => c.id !== item.id);
  const siblings = commandChildren(rest, parent);
  const at = Math.max(0, Math.min(siblings.length, Math.trunc(index)));
  // Before the sibling now at `at`; else after the last sibling's submenu
  // (or the owner's own place), so the list reads depth first.
  const after = (id: string) => {
    const inside = commandWithDescendants(rest, [id]);
    let last = rest.findIndex((c) => c.id === id);
    rest.forEach((c, i) => {
      if (inside.has(c.id)) last = Math.max(last, i);
    });
    return last + 1;
  };
  const pivot =
    at < siblings.length
      ? rest.indexOf(defined(siblings[at], "required siblings[at]"))
      : siblings.length
        ? after(defined(siblings[siblings.length - 1], "required siblings[siblings.length - 1]").id)
        : parent === null
          ? rest.length
          : rest.findIndex((c) => c.id === parent) + 1;
  return [...rest.slice(0, pivot), item, ...rest.slice(pivot)];
}

function withParent(item: CommandSpec, parent: string | null): CommandSpec {
  if ((item.parent ?? null) === parent) return item;
  const { parent: _was, ...rest } = item;
  return parent === null ? rest : { ...rest, parent };
}

function withCommands(doc: WindowDoc, commands: readonly CommandSpec[]): WindowDoc {
  if (commands.length === doc.commands.length && commands.every((c, i) => c === doc.commands[i]))
    return doc;
  return { ...doc, commands };
}

/** `names` without the ones in `gone`, or the same array when none were. */
function without(names: readonly string[], gone: ReadonlySet<string>): readonly string[] {
  return names.some((n) => gone.has(n)) ? names.filter((n) => !gone.has(n)) : names;
}

/** `names` with every `from` read as `to`, or the same array when none were. */
function renamed(names: readonly string[], from: string, to: string): readonly string[] {
  return names.includes(from) ? names.map((n) => (n === from ? to : n)) : names;
}

// ── Naming ────────────────────────────────────────────────────────────────

/** Text's words as one PascalCase identifier part: "&Save As…" →
 *  "SaveAs". Empty when the text has no letters or digits. */
export function textWord(text: string): string {
  const words = text
    .replace(/&/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const word = words.map((w) => defined(w[0], "required w[0]").toUpperCase() + w.slice(1)).join("");
  return /^[0-9]/.test(word) ? `Item${word}` : word;
}

/** The name a command's text suggests: top-level "File" → `file`; "Open"
 *  under a command named `file` → `fileOpen`. Text with no letters is
 *  `item`. */
export function suggestedCommandName(text: string, parentName: string | null): string {
  const word = textWord(text) || "Item";
  return parentName
    ? `${parentName}${word}`
    : defined(word[0], "required word[0]").toLowerCase() + word.slice(1);
}

/** A readable reason the name cannot name a command or popup, or null.
 *  Checked against the form's controls, its other commands and popups, and
 *  its code's members (names belong to the form). */
export function validateCommandName(
  doc: WindowDoc,
  id: string | null,
  name: string,
): string | null {
  if (RESERVED_COMMAND_NAMES.has(name)) return reservedNameReason(name);
  return validateControlName(doc, name, id);
}

/** `base`, else `base2`, `base3`… — the first name the form can take. */
export function freeCommandName(doc: WindowDoc, base: string, self: string | null = null): string {
  const ok = (name: string) => validateCommandName(doc, self, name) === null;
  if (ok(base)) return base;
  for (let n = 2; ; n++) if (ok(`${base}${String(n)}`)) return `${base}${String(n)}`;
}

// ── Command edits ─────────────────────────────────────────────────────────

export interface AddCommandOptions {
  /** The command to add under (null = the top level). */
  readonly parent: string | null;
  /** Among the parent's children; past the end = last. */
  readonly index: number;
  readonly text?: string;
  readonly id?: string;
}

export const NEW_COMMAND_TEXT = "New Command";

export function addCommand(
  doc: WindowDoc,
  options: AddCommandOptions,
): { doc: WindowDoc; item: CommandSpec } {
  const parent = options.parent === null ? null : (commandById(doc, options.parent) ?? null);
  if (options.parent !== null && !parent) throw new Error("That command is gone.");
  const id = options.id ?? newCommandId();
  const text = options.text ?? NEW_COMMAND_TEXT;
  const name = freeCommandName(doc, suggestedCommandName(text, parent?.name ?? null));
  const item: CommandSpec = {
    id,
    ...(parent ? { parent: parent.id } : {}),
    name,
    text,
    icon: null,
    group: "",
    shortcut: null,
    toggle: false,
    checked: false,
    enabled: true,
    visible: true,
    handler: null,
    tag: "",
  };
  return {
    doc: withCommands(doc, placeAmong(doc.commands, item, parent?.id ?? null, options.index)),
    item,
  };
}

/** Deleting a command deletes its submenu, and takes every deleted name out
 *  of the form's toolbar, title list and popups. */
export function deleteCommands(doc: WindowDoc, ids: readonly string[]): WindowDoc {
  const gone = commandWithDescendants(doc.commands, ids);
  if (gone.size === 0) return doc;
  const names = new Set(doc.commands.filter((c) => gone.has(c.id)).map((c) => c.name));
  const entries = without(doc.toolbar.entries, names);
  const popups = doc.popups.map((p) => {
    const items = without(p.items, names);
    return items === p.items ? p : { ...p, items };
  });
  return {
    ...doc,
    commands: doc.commands.filter((c) => !gone.has(c.id)),
    titleCommands: without(doc.titleCommands, names),
    toolbar: entries === doc.toolbar.entries ? doc.toolbar : { ...doc.toolbar, entries },
    popups: popups.every((p, i) => p === doc.popups[i]) ? doc.popups : popups,
  };
}

/** Everywhere the form refers to the command named `from`, read `to`. */
function renameReferences(doc: WindowDoc, from: string, to: string): WindowDoc {
  if (from === to) return doc;
  const entries = renamed(doc.toolbar.entries, from, to);
  const popups = doc.popups.map((p) => {
    const items = renamed(p.items, from, to);
    return items === p.items ? p : { ...p, items };
  });
  return {
    ...doc,
    titleCommands: renamed(doc.titleCommands, from, to),
    toolbar: entries === doc.toolbar.entries ? doc.toolbar : { ...doc.toolbar, entries },
    popups: popups.every((p, i) => p === doc.popups[i]) ? doc.popups : popups,
  };
}

/** Move a command (with its submenu) to `index` among `parent`'s children,
 *  the index counted with the command already taken out. Refused (the
 *  document comes back unchanged) into itself or its own submenu. */
export function moveCommand(
  doc: WindowDoc,
  id: string,
  parent: string | null,
  index: number,
): WindowDoc {
  const from = findCommand(doc.commands, id);
  if (!from) return doc;
  if (parent !== null) {
    const target = commandById(doc, parent);
    if (!target || commandWithDescendants(doc.commands, [id]).has(parent)) return doc;
  }
  const rest = doc.commands.filter((c) => c.id !== id);
  const at = Math.max(0, Math.min(commandChildren(rest, parent).length, Math.trunc(index)));
  if (from.parent === parent && from.index === at) return doc;
  return withCommands(doc, placeAmong(doc.commands, withParent(from.item, parent), parent, at));
}

export type CommandStep = "up" | "down" | "indent" | "outdent";

/** Where a Move Up / Move Down / Indent / Outdent puts the command, or null
 *  when it cannot go that way. Indent makes it the last command of the
 *  submenu of the command above it; Outdent puts it just after its parent. */
export function stepTarget(
  doc: WindowDoc,
  id: string,
  step: CommandStep,
): { parent: string | null; index: number } | null {
  const place = findCommand(doc.commands, id);
  if (!place) return null;
  switch (step) {
    case "up":
      return place.index > 0 ? { parent: place.parent, index: place.index - 1 } : null;
    case "down":
      return place.index < place.siblings.length - 1
        ? { parent: place.parent, index: place.index + 1 }
        : null;
    case "indent": {
      const above = itemAt(place.siblings, place.index - 1);
      if (!above) return null;
      return { parent: above.id, index: commandChildren(doc.commands, above.id).length };
    }
    case "outdent": {
      if (place.parent === null) return null;
      const up = defined(
        findCommand(doc.commands, place.parent),
        "findCommand(doc.commands, place.parent) must exist",
      );
      return { parent: up.parent, index: up.index + 1 };
    }
  }
}

export function stepCommand(doc: WindowDoc, id: string, step: CommandStep): WindowDoc {
  const target = stepTarget(doc, id, step);
  return target ? moveCommand(doc, id, target.parent, target.index) : doc;
}

export type CommandPropKey =
  | "name"
  | "text"
  | "icon"
  | "group"
  | "shortcut"
  | "toggle"
  | "checked"
  | "enabled"
  | "visible"
  | "handler"
  | "tag";

export const COMMAND_PROP_KEYS: readonly CommandPropKey[] = [
  "name",
  "text",
  "icon",
  "group",
  "shortcut",
  "toggle",
  "checked",
  "enabled",
  "visible",
  "handler",
  "tag",
];

/** Set one property. Throws with a readable reason when the value is
 *  refused. Changing the text of a command whose name still follows its
 *  text (the suggested name) renames it too, as far as the new name is
 *  free; a rename rewrites the toolbar, title list and popups with it. */
export function setCommandProp(
  doc: WindowDoc,
  id: string,
  key: CommandPropKey,
  value: string | boolean | null,
): WindowDoc {
  const place = findCommand(doc.commands, id);
  if (!place) return doc;
  const item = place.item;
  const text = value === null ? "" : String(value);
  let change: Partial<CommandSpec>;
  switch (key) {
    case "name": {
      if (text === item.name) return doc;
      const reason = validateCommandName(doc, id, text);
      if (reason) throw new Error(reason);
      change = { name: text };
      break;
    }
    case "text": {
      change = { text };
      const parentName = place.parent ? (commandById(doc, place.parent)?.name ?? null) : null;
      const suggested = suggestedCommandName(item.text, parentName);
      const followed =
        item.name.startsWith(suggested) && /^[0-9]*$/.test(item.name.slice(suggested.length));
      if (followed) {
        const name = freeCommandName(doc, suggestedCommandName(text, parentName), id);
        if (name !== item.name) change = { text, name };
      }
      break;
    }
    case "icon":
      change = { icon: text.trim() || null };
      break;
    case "group":
      change = { group: text.trim() };
      break;
    case "toggle":
    case "checked":
    case "enabled":
    case "visible":
      change = { [key]: value === true || value === "true" };
      break;
    case "shortcut":
      // The row shows the stored chord as a hint; committing that text as
      // shown keeps the chord (off a Mac, ctrl+tab shows as Ctrl+Tab, which
      // typed afresh would be mod+tab).
      change = {
        shortcut: !text.trim()
          ? null
          : item.shortcut && text === formatShortcut(item.shortcut)
            ? item.shortcut
            : parseShortcut(text),
      };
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
  if (COMMAND_PROP_KEYS.every((k) => next[k] === item[k])) return doc;
  const edited = withCommands(
    doc,
    doc.commands.map((c) => (c.id === id ? next : c)),
  );
  return renameReferences(edited, item.name, next.name);
}

/** Bind one of a command's rows (COMMAND_BIND_KEYS) to a formula, one way;
 *  null unbinds it. A blank formula unbinds too. */
export function setCommandBind(
  doc: WindowDoc,
  id: string,
  key: string,
  formula: string | null,
): WindowDoc {
  if (!COMMAND_BIND_KEYS.includes(key))
    throw new Error(`A command binds only ${COMMAND_BIND_KEYS.join(", ")}.`);
  const item = commandById(doc, id);
  if (!item) return doc;
  const text = formula?.trim() ?? "";
  const { [key]: was, ...rest } = item.binds ?? {};
  if ((was?.formula ?? "") === text) return doc;
  const binds = text ? { ...rest, [key]: { formula: text } } : rest;
  const { binds: _old, ...base } = item;
  const next: CommandSpec = Object.keys(binds).length ? { ...base, binds } : base;
  return withCommands(
    doc,
    doc.commands.map((c) => (c.id === id ? next : c)),
  );
}

/** Every shortcut the form's commands use → the command, first one wins.
 *  Disabled commands are included: whether one may run is a run-time
 *  question. */
export function commandShortcuts(commands: readonly CommandSpec[]): Map<string, CommandSpec> {
  const out = new Map<string, CommandSpec>();
  for (const c of commands) if (c.shortcut && !out.has(c.shortcut)) out.set(c.shortcut, c);
  return out;
}

// ── Toolbar, title list ───────────────────────────────────────────────────

/** Set the form's toolbar. The same document comes back when it is the
 *  toolbar already there. */
function hasToolbarLabels(
  toolbar: Omit<FormToolbarSpec, "labels"> & { labels: string },
): toolbar is FormToolbarSpec {
  return toolbar.labels === "icons" || toolbar.labels === "icons-and-text";
}

export function setToolbar(
  doc: WindowDoc,
  toolbar: Omit<FormToolbarSpec, "labels"> & { labels: string },
): WindowDoc {
  if (!hasToolbarLabels(toolbar))
    throw new Error(`Toolbar labels are "icons" or "icons-and-text", not "${toolbar.labels}".`);
  const same =
    doc.toolbar.labels === toolbar.labels &&
    doc.toolbar.entries.length === toolbar.entries.length &&
    doc.toolbar.entries.every((e, i) => e === toolbar.entries[i]);
  if (same) return doc;
  const empty = toolbar.labels === "icons" && toolbar.entries.length === 0;
  return { ...doc, toolbar: empty ? DEFAULT_FORM_TOOLBAR : toolbar };
}

// ── Popups ────────────────────────────────────────────────────────────────

export interface AddPopupOptions {
  readonly id?: string;
  readonly name?: string;
  readonly items?: readonly string[];
}

export const NEW_POPUP_NAME = "popup";

export function addPopup(
  doc: WindowDoc,
  options: AddPopupOptions = {},
): { doc: WindowDoc; popup: PopupSpec } {
  const name = options.name ?? freeCommandName(doc, NEW_POPUP_NAME);
  const reason = validateCommandName(doc, null, name);
  if (reason) throw new Error(reason);
  const popup: PopupSpec = {
    id: options.id ?? newPopupId(),
    name,
    items: options.items ?? [],
  };
  return { doc: { ...doc, popups: [...doc.popups, popup] }, popup };
}

export function deletePopup(doc: WindowDoc, id: string): WindowDoc {
  return popupById(doc, id) ? { ...doc, popups: doc.popups.filter((p) => p.id !== id) } : doc;
}

export function setPopupItems(doc: WindowDoc, id: string, items: readonly string[]): WindowDoc {
  const popup = popupById(doc, id);
  if (!popup) return doc;
  if (popup.items.length === items.length && popup.items.every((n, i) => n === items[i]))
    return doc;
  return { ...doc, popups: doc.popups.map((p) => (p.id === id ? { ...p, items } : p)) };
}

/** Rename a popup. Throws with a readable reason when the name is refused. */
export function renamePopup(doc: WindowDoc, id: string, name: string): WindowDoc {
  const popup = popupById(doc, id);
  if (!popup || popup.name === name) return doc;
  const reason = validateCommandName(doc, id, name);
  if (reason) throw new Error(reason);
  return { ...doc, popups: doc.popups.map((p) => (p.id === id ? { ...p, name } : p)) };
}
