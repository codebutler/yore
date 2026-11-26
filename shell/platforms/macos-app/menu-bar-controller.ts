// The macOS menu bar of a packaged app, from the focused window's commands.
// The menus are the title palette's groups (`paletteGroups`), in the Mac's
// order: File (the document commands), Edit, the app's own groups, Window,
// then Help (the app's group titled "Help", if it has one: the system adds
// its search either way). Labels, key equivalents, enabled and checked
// states follow the commands; a change is pushed at the next refresh (once
// per pump), and only when the bar it gives differs from the last one pushed.
//
// A key equivalent runs its command once, from the menu: the native side
// drops SDL's copy of every key-down the menu bar takes (metal.mm,
// `MetalApp::takenByMenu`), so the window's keymap never sees it. To keep
// the menu and the keymap agreeing on which command a key runs, a chord is
// given to one item only — the first enabled command in the window's keymap
// order — and only a chord with ⌘ or ⌃: a plain or ⌥ key would be taken
// from a text field, so it stays the window's.

import type { Command } from "../../../sdk/gui/commands.ts";
import { Menu } from "../../../sdk/gui/toolkit.ts";
import { parseChord } from "../../../sdk/gui/shortcuts.ts";
import { menuRows, watchMenu } from "../../../sdk/gui/internal/menu-tree.ts";
import type { MenuItem } from "../../../sdk/gui/internal/menu-engine.ts";
import { paletteGroups, type PaletteWindow } from "../../../sdk/gui/internal/palette-model.ts";
import { effect, onCleanup, root, signal, untrack } from "../../../sdk/std/signal.ts";
import {
  NATIVE_MENU_CHORDS,
  menuBarJson,
  type MenuBarDescription,
  type MenuBarItem,
  type MenuBarMenu,
  type MenuBarRole,
  type NativeMenuBarHost,
} from "../../../sdk/platform/native/macos/menu-bar.ts";

/** What the menu bar reads of a window: its commands (a `Window`). */
export type MenuBarWindow = PaletteWindow;

/** The window system's groups, by the title `paletteGroups` gives them. */
const ROLES: Readonly<Record<string, MenuBarRole>> = {
  File: "file",
  Edit: "edit",
  Window: "window",
  Help: "help",
};

/** The Mac's keys for two Window commands, where no other command has them. */
const MAC_WINDOW_CHORDS: Readonly<Record<string, string>> = {
  "window.close": "mod+w",
  "window.minimize": "mod+m",
};

/** Separates a command id from the path of a row of its `Menu` submenu in an
 *  item's id ("text.voice#2"). */
const ROW_PATH = "#";

const SEPARATOR: MenuBarItem = Object.freeze({
  id: null,
  label: "",
  shortcut: null,
  enabled: false,
  checked: null,
  separator: true,
});

/** A chord's identity as a key equivalent (⌘ and mod are one key on a Mac). */
function chordKey(chord: string): string | null {
  const c = parseChord(chord);
  const command = c.mod || c.meta;
  if (!command && !c.ctrl) return null;
  return `${c.ctrl ? "c" : ""}${c.alt ? "a" : ""}${c.shift ? "s" : ""}${command ? "m" : ""}:${c.key.toLowerCase()}`;
}

/** Every command a window's keymap knows, in its order: each command, then
 *  its submenu's children. */
function keymapOrder(commands: readonly Command[]): Command[] {
  const out: Command[] = [];
  const seen = new Set<Command>();
  const walk = (list: readonly Command[]) => {
    for (const command of list) {
      if (seen.has(command)) continue;
      seen.add(command);
      out.push(command);
      walk(command.getChildren());
    }
  };
  walk(commands);
  return out;
}

/** Which command shows which key equivalent: each chord once, the first
 *  enabled command's (as the keymap runs it), never one AppKit answers. */
function keyEquivalents(commands: readonly Command[]): Map<Command, string> {
  const claimed = new Set(NATIVE_MENU_CHORDS.map((chord) => chordKey(chord)));
  const assigned = new Map<Command, string>();
  const ordered = keymapOrder(commands);
  for (const enabled of [true, false])
    for (const command of ordered) {
      if (command.isEnabled() !== enabled) continue;
      for (const chord of command.getShortcuts()) {
        const key = chordKey(chord);
        if (key === null) continue;
        if (!claimed.has(key)) assigned.set(command, chord);
        claimed.add(key);
        break;
      }
    }
  for (const command of ordered) {
    const chord = MAC_WINDOW_CHORDS[command.id];
    if (!chord || claimed.has(chordKey(chord))) continue;
    claimed.add(chordKey(chord));
    assigned.set(command, chord);
  }
  return assigned;
}

/** The items of a `Menu` submenu's rows as it stands (its Open handlers are
 *  program code, and are not run). */
function rowItems(
  rows: readonly MenuItem[],
  prefix: string,
  seen: (menu: Menu) => void,
): MenuBarItem[] {
  return rows.map((row, index): MenuBarItem => {
    if (row.separator) return SEPARATOR;
    const id = `${prefix}${prefix.includes(ROW_PATH) ? "." : ROW_PATH}${String(index)}`;
    if (row.header !== undefined)
      return { id: null, label: row.header, shortcut: null, enabled: false, checked: null };
    const label = row.label ?? "";
    const checked = row.current ? true : row.indicator ? false : null;
    if (row.items !== undefined) {
      const children = isMenu(row.items) ? submenuItems(row.items, id, seen) : [];
      const enabled = !row.disabled && children.length > 0;
      return { id: null, label, shortcut: null, enabled, checked, children };
    }
    return { id, label, shortcut: null, enabled: !row.disabled, checked };
  });
}

function isMenu(source: MenuItem["items"]): source is Menu {
  return source instanceof Menu;
}

function submenuItems(menu: Menu, prefix: string, seen: (menu: Menu) => void): MenuBarItem[] {
  seen(menu);
  return rowItems(menuRows(menu), prefix, seen);
}

function commandItem(
  command: Command,
  keys: Map<Command, string>,
  seen: (menu: Menu) => void,
): MenuBarItem {
  const label = command.getLabel();
  const enabled = command.isEnabled();
  const checked = command.isChecked();
  const children = command.getChildren();
  if (children.length)
    return {
      id: null,
      label,
      shortcut: null,
      enabled,
      checked,
      children: children.map((child) => commandItem(child, keys, seen)),
    };
  const submenu = command.getSubmenu();
  if (submenu) {
    // A menu that fills itself as it opens (Recents) has no rows until then,
    // and a menu bar cannot ask it while AppKit tracks the menu: it shows
    // as a disabled item rather than an empty flyout.
    const rows = submenuItems(submenu, command.id, seen);
    return {
      id: null,
      label,
      shortcut: null,
      enabled: enabled && rows.length > 0,
      checked,
      children: rows,
    };
  }
  return { id: command.id, label, shortcut: keys.get(command) ?? null, enabled, checked };
}

/**
 * The menu bar for `win`'s commands (no window: Edit, Window and Help,
 * empty). `seen` hears each `Menu` submenu read, whose changes are not
 * signals.
 */
export function menuBarFor(
  win: MenuBarWindow | null,
  appLabel: string,
  seen: (menu: Menu) => void = () => {},
): MenuBarDescription {
  const groups = win ? paletteGroups(win) : [];
  const keys = keyEquivalents(win ? win.commands() : []);
  const menus = new Map<string, MenuBarMenu>();
  for (const group of groups) {
    const items: MenuBarItem[] = group.rows.flatMap((row): MenuBarItem[] => {
      if (row.kind === "separator") return [SEPARATOR];
      if (row.kind === "command") return [commandItem(row.command, keys, seen)];
      return [];
    });
    menus.set(group.title, { title: group.title, role: ROLES[group.title] ?? null, items });
  }
  const own = (title: string): MenuBarMenu =>
    menus.get(title) ?? { title, role: ROLES[title] ?? null, items: [] };
  const ordered: MenuBarMenu[] = [];
  if (menus.has("File")) ordered.push(own("File"));
  ordered.push(own("Edit"));
  for (const [title, menu] of menus) if (!(title in ROLES)) ordered.push(menu);
  ordered.push(own("Window"), own("Help"));
  return { appLabel, menus: ordered };
}

/** What `menuBarWindowOf` reads of the window system. */
export interface MenuBarWindowSystem<W> {
  /** The window `win` is a tool window (a dock panel's float) of, or null. */
  toolOwnerOf(win: W): W | null;
  /** Whether `win` takes keys now (not while a modal of the app has them). */
  acceptsWindowInput(win: W): boolean;
}

/**
 * The window whose commands the menu bar shows while `key` has the keyboard:
 * `key` itself, or the window it is a tool window of (the History float
 * shows its document's File and Edit, and Close closes the document, which
 * takes its floats with it). None while a modal of the app has the keys (a
 * sheet's or dialog's own window is the key window then), so no item acts
 * on a window behind it.
 */
export function menuBarWindowOf<W>(key: W | null, system: MenuBarWindowSystem<W>): W | null {
  if (key === null) return null;
  const win = system.toolOwnerOf(key) ?? key;
  return system.acceptsWindowInput(key) && system.acceptsWindowInput(win) ? win : null;
}

/** The command `id` names among `win`'s, its submenus' children included. */
function findCommand(win: MenuBarWindow, id: string): Command | null {
  return keymapOrder(win.commands()).find((command) => command.id === id) ?? null;
}

/** Chooses the row of `command`'s `Menu` submenu at `path`, provided the
 *  rows on the way still have the labels the bar showed (`labels`). */
function chooseRow(command: Command, path: readonly number[], labels: readonly string[]): boolean {
  let menu: Menu | null = command.getSubmenu();
  for (let i = 0; i < path.length && menu; i++) {
    const row = menuRows(menu)[path[i] ?? -1];
    // A row at that place that is not the one the bar showed (its rows
    // changed since the push) is never run in its stead.
    if (!row || row.disabled || (row.header ?? row.label ?? "") !== labels[i]) return false;
    if (i + 1 === path.length) {
      const action = row.action ?? row.run;
      if (!action) return false;
      void Promise.resolve(action()).catch((error: unknown) => {
        console.error("[macos-menu-bar] a menu row failed", error);
      });
      return true;
    }
    menu = isMenu(row.items) ? row.items : null;
  }
  return false;
}

/** The labels from a `Menu` submenu's top down to each of its rows in
 *  `description`, by the row's id (`<command>#<path>`). */
function labelsOfRows(description: MenuBarDescription): Map<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  const walk = (items: readonly MenuBarItem[], trail: readonly string[], inRows: boolean) => {
    for (const item of items) {
      if (item.separator) continue;
      // A command's submenu children are commands; a row's id has a path.
      const isRow = inRows || (item.id?.includes(ROW_PATH) ?? false);
      const here = isRow ? [...trail, item.label] : [];
      if (item.id?.includes(ROW_PATH)) out.set(item.id, here);
      if (item.children) {
        const rows = item.children.some((child) => child.id?.includes(ROW_PATH) ?? false);
        walk(item.children, isRow ? here : [], isRow || rows);
      }
    }
  };
  for (const menu of description.menus) walk(menu.items, [], false);
  return out;
}

/** A running menu bar (`startMenuBar`). */
export interface MenuBar {
  /** Follows the focused window, and pushes the bar if it changed. Once per
   *  pump. */
  refresh(): void;
  /** Runs the item `id` names (app event 38) on the window focused now;
   *  false when nothing ran (gone, or disabled). */
  run(id: string): boolean;
  dispose(): void;
}

/** Keeps `native`'s menu bar the focused window's (`focused`, read at every
 *  refresh), and runs the items chosen from it. */
export function startMenuBar(
  native: NativeMenuBarHost,
  focused: () => MenuBarWindow | null,
  appLabel: string,
): MenuBar {
  const focus = signal(untrack(focused));
  // A `Menu` submenu changes outside signals: a change it reports is read
  // again at the next refresh (never from inside its own notification, which
  // the read would subscribe to again).
  const menuChanges = signal(0);
  let menusChanged = false;
  let latest = "";
  let pushed: string | null = null;
  let disposed = false;
  const stop = root((dispose) => {
    effect(() => {
      menuChanges.get();
      const watched = new Set<Menu>();
      try {
        latest = menuBarJson(menuBarFor(focus.get(), appLabel, (menu) => watched.add(menu)));
      } catch (error) {
        console.error("[macos-menu-bar] the menu bar could not be read", error);
      }
      const unwatch = [...watched].map((menu) =>
        watchMenu(menu, () => {
          menusChanged = true;
        }),
      );
      onCleanup(() => {
        for (const release of unwatch) release();
      });
    });
    return dispose;
  });
  // The labels on the way to each `Menu` row the pushed bar shows, by id: a
  // click on one is checked against them.
  let rowLabels = new Map<string, readonly string[]>();
  const push = () => {
    if (disposed || latest === pushed) return;
    pushed = latest;
    rowLabels = labelsOfRows(JSON.parse(latest) as MenuBarDescription);
    native.setMenu(latest);
  };
  push();
  return {
    refresh() {
      if (disposed) return;
      const win = focused();
      if (win !== untrack(() => focus.get())) focus.set(win);
      if (menusChanged) {
        menusChanged = false;
        menuChanges.set(untrack(() => menuChanges.get()) + 1);
      }
      push();
    },
    run(id) {
      const win = focused();
      if (!win) return false;
      const at = id.indexOf(ROW_PATH);
      const command = findCommand(win, at < 0 ? id : id.slice(0, at));
      if (!command) return false;
      if (at < 0) return command.run();
      const labels = rowLabels.get(id);
      if (!labels || !command.isEnabled()) return false;
      return chooseRow(
        command,
        id
          .slice(at + 1)
          .split(".")
          .map(Number),
        labels,
      );
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}
