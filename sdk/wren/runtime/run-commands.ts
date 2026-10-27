// Wrench run-time commands — pure, no DOM. A form's Commands-panel commands
// as the toolkit's Command objects on its run window, built afresh each time
// the form loads, with the toolbar slot it declared, its curated title list
// and its designed popup menus (rows that follow their commands). The
// Command is the live state: code changes one (enabled, checked, label) and
// the toolbar button, palette row and popup row follow. runtime.ts and the
// test program host both build through here, so the two cannot drift; only
// what a run does (send the Run event to the form's handler) is theirs.
//
// Also here: the window's system commands a form's component tray adds — a
// tray Store's Undo / Redo (the window's edit operations) and History
// (`form.history`), and a tray Share's Share… (`form.share`).

import { computed, signal, untrack, type ReadSignal } from "../../std/signal.ts";
import { Command, Menu, type EditOperation, type Window } from "../../gui/toolkit.ts";
import type { CommandSpec, FormDoc } from "./form-model.ts";
import { commandChildren } from "./command-model.ts";

/** A tray Store's History command's id. */
export const FORM_HISTORY_COMMAND = "form.history";
/** A tray Share's Share… command's id. */
export const FORM_SHARE_COMMAND = "form.share";
/** A shared document's YoreLink… / Stop YoreLink command's id. */
export const DOCUMENT_SHARE_COMMAND = "document.share";

/** One loaded form's commands. */
export interface FormCommands {
  /** Each designed command, by its designer id (what the form's getters
   *  and the handlers route by). */
  readonly byId: ReadonlyMap<string, Command>;
  /** Each designed popup menu, by its designer id. */
  readonly popups: ReadonlyMap<string, Menu>;
  /** The Commands panel's command each Command was built from. */
  readonly specOf: ReadonlyMap<Command, CommandSpec>;
}

/** What a designer key name is as a chord key (`KeyboardEvent.key`,
 *  lowercased). */
const CHORD_KEYS: Readonly<Record<string, string>> = {
  Up: "arrowup",
  Down: "arrowdown",
  Left: "arrowleft",
  Right: "arrowright",
  Space: "space",
};

/** A Commands-panel shortcut ("Ctrl+Shift+S", parseShortcut's spelling) as
 *  a toolkit chord ("mod+shift+s"). Ctrl is Ctrl or ⌘ (`mod`), as it was. */
export function shortcutChord(shortcut: string): string {
  const parts = shortcut.split("+");
  const key = parts.pop()!;
  const mods = parts.map((m) => (m === "Ctrl" ? "mod" : m.toLowerCase()));
  return [...mods, CHORD_KEYS[key] ?? key.toLowerCase()].join("+");
}

/** The method a run of the command `spec` designed calls on its form, or
 *  null when it has none (or the form's code does not declare it). */
export function commandMethod(
  spec: CommandSpec,
  handlers: ReadonlyMap<string, number>,
): string | null {
  if (!spec.handler) return null;
  return handlers.has(spec.handler) ? spec.handler : null;
}

/**
 * The form's commands as Commands on its run window: each one added
 * (submenu children too, so their keys run them) with the Commands panel's
 * text, glyph, group, shortcut, enabled state, tag and — for a toggle — its
 * check. The window's toolbar slot is declared with the form's default
 * arrangement, its title list is the form's, and each popup is a Menu of
 * its commands' rows. `run` hears every run of a designed command (a
 * palette pick, its key, a toolbar button, a popup row), before any block
 * code gave its onRun. A UserControl has no window of its own (`window`
 * null): its commands are built for its code and popups, on no window.
 */
export function buildFormCommands(
  doc: FormDoc,
  window: Window | null,
  run: (command: Command, spec: CommandSpec) => void = () => {},
): FormCommands {
  const byId = new Map<string, Command>();
  const byName = new Map<string, Command>();
  const specOf = new Map<Command, CommandSpec>();
  const all: Command[] = [];
  const build = (parent: string | null): Command[] =>
    commandChildren(doc.commands, parent).map((spec) => {
      const command = new Command(spec.name, spec.text)
        .icon(spec.icon)
        .group(spec.group)
        .enabled(spec.enabled)
        .checked(spec.toggle ? spec.checked : null)
        .tag(spec.tag);
      if (spec.shortcut) command.shortcut(shortcutChord(spec.shortcut));
      command.onRun(() => run(command, spec));
      byId.set(spec.id, command);
      byName.set(spec.name, command);
      specOf.set(command, spec);
      all.push(command);
      const children = build(spec.id);
      if (children.length) command.submenu(children);
      return command;
    });
  build(null);
  if (window) {
    for (const command of all) window.addCommand(command);
    window.toolbar(doc.toolbar.entries, { id: doc.form.name, labels: doc.toolbar.labels });
    window.titleCommands(doc.titleCommands);
  }
  const popups = new Map<string, Menu>();
  for (const popup of doc.popups) {
    const rows: Menu[] = [];
    for (const item of popup.items) {
      if (item === "separator") rows.push(new Menu().separator());
      else {
        const command = byName.get(item);
        if (command) rows.push(command.menuItem());
      }
    }
    popups.set(popup.id, new Menu().replaceItems(rows));
  }
  return { byId, popups, specOf };
}

/** Puts system commands at the end of the window's title list, after a
 *  rule when the form listed its own. */
export function appendTitleCommands(window: Window, ids: readonly string[]): void {
  if (!ids.length) return;
  const own = window.getTitleCommands();
  window.titleCommands([...own, ...(own.length ? ["separator"] : []), ...ids]);
}

/** What a tray Store's commands act on: its history, once it has posted. */
export interface StoreHistoryCommands {
  /** The Store's history arrived (or was replaced): Undo, Redo and History
   *  act on it from now on. */
  attach(history: StoreHistory): void;
}

/** The part of a window history the tray Store's commands read. */
export interface StoreHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;
  subscribe?(listener: () => void): () => void;
}

/**
 * A tray Store's commands on its form's window: the window performs Undo
 * and Redo on the Store's history (its edit operations, so `edit.undo` /
 * `edit.redo` and their keys reach it, and a focused text field keeps its
 * own), and `form.history` ("History") opens the History panel. Both wait,
 * disabled, until the Store posts its history.
 */
export function addStoreHistoryCommands(
  window: Window,
  showHistory: () => void,
): StoreHistoryCommands {
  const history = signal<StoreHistory | null>(null);
  const changes = signal(0);
  const bump = () => changes.set(untrack(() => changes.get()) + 1);
  const operations: ReadSignal<readonly EditOperation[]> = computed(() => {
    changes.get();
    const h = history.get();
    const out: EditOperation[] = [];
    if (h?.canUndo()) out.push("undo");
    if (h?.canRedo()) out.push("redo");
    return out;
  });
  window.bindEditOperations(operations);
  window.onEditCommand((operation) => {
    const h = untrack(() => history.get());
    if (!h) return;
    if (operation === "undo" && h.canUndo()) h.undo();
    else if (operation === "redo" && h.canRedo()) h.redo();
  });
  window.addCommand(
    new Command(FORM_HISTORY_COMMAND, "History")
      .icon("clock")
      .group("Edit")
      .bindEnabled(computed(() => history.get() !== null))
      .onRun(() => showHistory()),
  );
  let unsubscribe: () => void = () => {};
  return {
    attach(next) {
      unsubscribe();
      unsubscribe = next.subscribe?.(bump) ?? (() => {});
      history.set(next);
      bump();
    },
  };
}

/**
 * A tray Share's Share… command (`form.share`) on its form's window: the
 * invite sheet, enabled while `available` reads true (the Share has a
 * session to show).
 */
export function addTrayShareCommand(
  window: Window,
  available: ReadSignal<boolean>,
  show: () => void,
): Command {
  const command = new Command(FORM_SHARE_COMMAND, "Share…")
    .icon("handshake")
    .group("Share")
    .bindEnabled(available)
    .onRun(() => show());
  window.addCommand(command);
  return command;
}
