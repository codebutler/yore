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
import { parseShortcut } from "./command-shortcut.ts";
import { editChords } from "../../gui/internal/edit-operations.ts";
import {
  availableShortcuts,
  chordMatches,
  parseChord,
  type ChordSample,
} from "../../gui/shortcuts.ts";
import type { HistoryTimeline } from "../../gui/internal/history-timeline.ts";
import type { WindowHistory } from "../../system/windows/internal/window-policy-state.ts";

/** A tray Store's History command's id. */
export const FORM_HISTORY_COMMAND = "form.history";
/** A tray Share's Share… command's id. */
export const FORM_SHARE_COMMAND = "form.share";
/** A shared document's YoreLink… / Stop YoreLink command's id. Not the
 *  `<app>.share` the desktop's apps use: a made app's id is no command
 *  namespace of its own (its form's commands are bare names), and `doc.*`
 *  is the document system's, so the run window names it for what it shares. */
export const DOCUMENT_SHARE_COMMAND = "document.share";
/** A tray Store's own Undo, on a window the window system gives no `edit.*`
 *  (a modal form's sheet). */
export const FORM_UNDO_COMMAND = "form.undo";
/** A tray Store's own Redo, likewise. */
export const FORM_REDO_COMMAND = "form.redo";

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

/** A Commands-panel shortcut ("Ctrl+Shift+S", parseShortcut's spelling,
 *  any case: "ctrl+s") as a toolkit chord ("mod+shift+s"). Ctrl is Ctrl or
 *  ⌘ (`mod`), as it was. Anything parseShortcut refuses is taken as a chord
 *  already ("mod+s", "meta+k") and kept as written. */
export function shortcutChord(shortcut: string): string {
  let normal: string;
  try {
    normal = parseShortcut(shortcut);
  } catch {
    return shortcut;
  }
  const parts = normal.split("+");
  const key = parts.pop()!;
  const mods = parts.map((m) => (m === "Ctrl" ? "mod" : m.toLowerCase()));
  return [...mods, CHORD_KEYS[key] ?? key.toLowerCase()].join("+");
}

/** A form's command: its shortcuts, set by the designer or by the form's
 *  code (`save.shortcut = "Ctrl+S"`), are spelled as the Commands panel
 *  spells them and read back as chords (`mod+s`). */
class FormCommand extends Command {
  override shortcut(chord: string | null, ...more: string[]): this {
    return super.shortcut(chord === null ? null : shortcutChord(chord), ...more.map(shortcutChord));
  }
}

/** What a form's commands are built with. */
export interface FormCommandOptions {
  /** Hears every run of a designed command (a palette pick, its key, a
   *  toolbar button, a popup row), before any block code gave its onRun. */
  readonly run?: (command: Command, spec: CommandSpec) => void;
  /** Where the user's arrangement of the toolbar is kept, under the app: a
   *  project's forms (and a made app's) apart from another's. Defaults to
   *  the form's name. */
  readonly toolbarId?: string;
}

/** The entries with no separator first, last or after another. */
export function tidySeparators<T>(entries: readonly T[], isSeparator: (entry: T) => boolean): T[] {
  const out: T[] = [];
  for (const entry of entries) {
    if (isSeparator(entry) && (out.length === 0 || isSeparator(out.at(-1)!))) continue;
    out.push(entry);
  }
  while (out.length && isSeparator(out.at(-1)!)) out.pop();
  return out;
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
 * its commands' rows (a name no command has is left out, and the rules
 * around it tidied). A UserControl has no window of its own (`window`
 * null): its commands are built for its code and popups, on no window.
 */
export function buildFormCommands(
  doc: FormDoc,
  window: Window | null,
  options: FormCommandOptions = {},
): FormCommands {
  const run = options.run ?? (() => {});
  const byId = new Map<string, Command>();
  const byName = new Map<string, Command>();
  const specOf = new Map<Command, CommandSpec>();
  const all: Command[] = [];
  const build = (parent: string | null): Command[] =>
    commandChildren(doc.commands, parent).map((spec) => {
      const command = new FormCommand(spec.name, spec.text)
        .icon(spec.icon)
        .group(spec.group)
        .enabled(spec.enabled)
        .checked(spec.toggle ? spec.checked : null)
        .tag(spec.tag);
      if (spec.shortcut) command.shortcut(spec.shortcut);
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
    window.toolbar(doc.toolbar.entries, {
      id: options.toolbarId ?? doc.form.name,
      labels: doc.toolbar.labels,
    });
    window.titleCommands(doc.titleCommands);
  }
  const popups = new Map<string, Menu>();
  for (const popup of doc.popups) {
    const items = tidySeparators(
      popup.items.filter((item) => item === "separator" || byName.has(item)),
      (item) => item === "separator",
    );
    const rows = items.map((item) =>
      item === "separator" ? new Menu().separator() : byName.get(item)!.menuItem(),
    );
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
  /** The window has no `edit.undo` (the window system gives a sheet none):
   *  the Store adds its own Undo and Redo on the editing chords. True when
   *  it added them. */
  ensureEditCommands(): boolean;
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
  const own = (id: string, label: string, operation: "undo" | "redo") => {
    const chords = editChords(operation);
    return new Command(id, label)
      .icon(operation)
      .group("Edit")
      .shortcut(chords[0]!, ...chords.slice(1))
      .bindEnabled(
        computed(() => {
          changes.get();
          const h = history.get();
          return operation === "undo" ? !!h?.canUndo() : !!h?.canRedo();
        }),
      )
      .onRun(() => {
        const h = untrack(() => history.get());
        if (operation === "undo" && h?.canUndo()) h.undo();
        else if (operation === "redo" && h?.canRedo()) h.redo();
      });
  };
  return {
    ensureEditCommands() {
      if (window.command("edit.undo") || window.command(FORM_UNDO_COMMAND)) return false;
      window.addCommand(own(FORM_UNDO_COMMAND, "Undo", "undo"));
      window.addCommand(own(FORM_REDO_COMMAND, "Redo", "redo"));
      return true;
    },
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

/** How a desktop visual's form (a wallpaper) takes a key from the desktop:
 *  "all" — its KeyDown/KeyUp handlers, its Default/Cancel buttons and its
 *  commands' keys, while no window is active (the desktop has the focus);
 *  "form" — while a window is active, only what its own KeyDown/KeyUp
 *  handlers opted it into (its buttons too, as before), never its
 *  commands; "none" — nothing: a window is active and the form only has
 *  command keys, which are never taken from inside a window. */
export type DesktopKeyRoute = "all" | "form" | "none";

/** The route a key takes to a desktop visual's form now. */
export function desktopKeyRoute(handlesKeys: boolean, windowActive: boolean): DesktopKeyRoute {
  if (!windowActive) return "all";
  return handlesKeys ? "form" : "none";
}

/** A live command's key, including shortcuts assigned by Load. */
export function matchesLiveCommandKey(commands: readonly Command[], sample: ChordSample): boolean {
  return commands.some(
    (command) =>
      command.isEnabled() &&
      availableShortcuts(command.getShortcuts()).some((chord) =>
        chordMatches(parseChord(chord), sample),
      ),
  );
}

/** A wallpaper leaves desktop icons' Enter and Escape alone unless its form
 *  handles keys or a live command claims this exact chord. */
export function desktopVisualTakesKey(
  handlesKeys: boolean,
  windowActive: boolean,
  commands: readonly Command[],
  sample: ChordSample,
): boolean {
  return (
    desktopKeyRoute(handlesKeys, windowActive) !== "none" &&
    (handlesKeys || matchesLiveCommandKey(commands, sample))
  );
}

/** A tray Store's step, sent back to the program (the History panel's and
 *  Undo / Redo's). */
export type StoreStep = "undo" | "redo" | "jumpTo";

/** What a form's tray commands need from the run that hosts them. */
export interface FormTrayHooks {
  /** Run a Store's undo, redo or jumpTo in the program, which posts the
   *  next timeline. */
  step(trayId: string, op: StoreStep, arg: number | null): void;
  /** Open the History panel on the form's window. */
  showHistory(): void;
  /** Show the Share's invite sheet. */
  showShare(): void;
}

/** A form's tray commands, across its loads. The Store's history mirror and
 *  the Share's readiness are the form's; the commands are made on each
 *  load's window and go with it. */
export interface FormTray {
  /** The form loaded on `window`: the Store's commands (not on a document
   *  window, whose history is the document's) and the Share's. Returns the
   *  ids, for the title list: a Store's Undo and Redo lead (`edit.undo`,
   *  `edit.redo`, or the Store's own on a sheet once it shows), then
   *  History, then Share…. */
  install(window: Window, opts?: { readonly document?: boolean }): string[];
  /** The window shows: one the window system gave no `edit.*` (a modal
   *  form's sheet) gets the Store's own Undo and Redo, in its title list
   *  where `edit.undo` and `edit.redo` stood. */
  shown(): void;
  /** A Store posted its history (the form's first Store: one History panel
   *  per window, a second Store's posts are not shown). */
  postHistory(trayId: string, timeline: HistoryTimeline): void;
  /** The first Store's history, as the window's (the History panel), or
   *  null until it posts. */
  history(): WindowHistory | null;
  /** The Share posted its session: Share… has a sheet to show. */
  shareReady(): void;
  /** The form unloaded: the history starts over when it loads again. */
  unload(): void;
}

/** A tray Store's history as the page holds it (F16 § 10.5): the program
 *  posts the timeline after every change; undo, redo and jumpTo go back to
 *  it, and it answers with the next timeline. */
interface StoreMirror {
  readonly trayId: string;
  timeline: HistoryTimeline;
  readonly history: WindowHistory;
}

/** A form's tray commands for a form whose tray has a Store (`store`) and a
 *  Share (`share`) — what runtime.ts and the test program host share. */
export function formTray(
  tray: { readonly store: boolean; readonly share: boolean },
  hooks: FormTrayHooks,
): FormTray {
  let mirror: StoreMirror | null = null;
  const listeners = new Set<() => void>();
  let commands: StoreHistoryCommands | null = null;
  let installed: Window | null = null;
  const ready = signal(false);
  return {
    install(window, opts = {}) {
      const ids: string[] = [];
      commands = null;
      installed = window;
      if (tray.store && !opts.document) {
        commands = addStoreHistoryCommands(window, () => hooks.showHistory());
        if (mirror) commands.attach(mirror.history);
        ids.push("edit.undo", "edit.redo", FORM_HISTORY_COMMAND);
      }
      if (tray.share) {
        addTrayShareCommand(window, ready, () => hooks.showShare());
        ids.push(FORM_SHARE_COMMAND);
      }
      return ids;
    },
    shown() {
      if (!commands?.ensureEditCommands() || !installed) return;
      const own: Record<string, string> = {
        "edit.undo": FORM_UNDO_COMMAND,
        "edit.redo": FORM_REDO_COMMAND,
      };
      installed.titleCommands(installed.getTitleCommands().map((id) => own[id] ?? id));
    },
    postHistory(trayId, timeline) {
      if (mirror && mirror.trayId !== trayId) return;
      if (mirror) mirror.timeline = timeline;
      else {
        const step = (op: StoreStep, arg: number | null = null) => hooks.step(trayId, op, arg);
        const made: StoreMirror = {
          trayId,
          timeline,
          history: {
            canUndo: () => made.timeline.position > 0,
            canRedo: () => made.timeline.position < made.timeline.steps.length,
            undo: () => step("undo"),
            redo: () => step("redo"),
            timeline: () => made.timeline,
            jumpTo: (position) => step("jumpTo", position),
            subscribe: (listener) => {
              listeners.add(listener);
              return () => void listeners.delete(listener);
            },
          },
        };
        mirror = made;
        commands?.attach(made.history);
      }
      for (const listener of Array.from(listeners)) listener();
    },
    history: () => mirror?.history ?? null,
    shareReady() {
      ready.set(true);
    },
    unload() {
      mirror = null;
      commands = null;
      installed = null;
      listeners.clear();
    },
  };
}
