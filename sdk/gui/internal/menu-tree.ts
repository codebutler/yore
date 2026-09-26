// Menu — a menu as a retained tree of items: what a program builds, changes
// while it runs (text, a check mark, a disabled or hidden item, a submenu's
// items) and pops up (Window.popupMenu). Each open reads the tree
// as it is then, so a change shows the next time the menu opens.
//
// An item sits in at most one submenu: adding it elsewhere moves it. The
// menu engine (../menu.ts) draws it; `menuRows` turns a tree into the
// engine's rows and `menuForShortcut` finds the item a key stroke clicks —
// plumbing for the window system and embedders, not program API.

import type { JsonValue } from "../../std/json-value.ts";
import type { MenuItem } from "../menu.ts";
import { parseShortcut, strokeShortcut, type ShortcutStroke } from "./menu-shortcut.ts";

let rowsOf: (menu: Menu) => MenuItem[];
let shortcutIn: (menu: Menu, pressed: string) => Menu | null;

/**
 * A menu item — and, through its items, a menu: text, a check mark, a
 * shortcut, a submenu. Click handlers run when the user picks it (or presses
 * its shortcut). Build one in code and pop it up with a window's
 * `popupMenu(menu)`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Menu
 * var edit = Menu.new("Edit")
 * var copy = Menu.new("Copy").shortcut("Ctrl+C").onClick {|e| System.print("copied") }
 * edit.add(copy).add(Menu.new().separator()).add(Menu.new("Select All"))
 * System.print(edit.items().count) //> 3
 * System.print(copy.shortcut) //> Ctrl+C
 * ```
 */
export class Menu {
  static {
    rowsOf = (menu) => menu.#rows();
    shortcutIn = (menu, pressed) => menu.#shortcutItem(pressed);
  }
  #text: string;
  #checked = false;
  #enabled = true;
  #visible = true;
  #shortcut: string | null = null;
  #tag: JsonValue = null;
  #separator = false;
  readonly #items: Menu[] = [];
  #parent: Menu | null = null;
  readonly #clicks: (() => void)[] = [];

  /** A new item showing `text`. `Menu.new()` makes one to use as a separator
   *  or a menu that is only its items. */
  constructor(text: string = "") {
    this.#text = text;
  }

  /**
   * Sets what the item shows.
   *
   * @wren-text value
   */
  text(value: string): this {
    this.#own("text");
    this.#text = value;
    return this;
  }

  /** What the item shows. */
  getText(): string {
    return this.#text;
  }

  /** Shows or clears the item's check mark. */
  checked(value: boolean): this {
    this.#own("checked");
    this.#checked = value;
    return this;
  }

  /** Whether the item shows a check mark. */
  isChecked(): boolean {
    return this.#checked;
  }

  /** Lets the item be picked, or greys it out (its shortcut does nothing). */
  enabled(value: boolean): this {
    this.#own("enabled");
    this.#enabled = value;
    return this;
  }

  /** Whether the item can be picked. */
  isEnabled(): boolean {
    return this.#enabled;
  }

  /** Puts the item in its menu, or leaves it out. A hidden menu can still
   *  pop up its own items. */
  visible(value: boolean): this {
    this.#own("visible");
    this.#visible = value;
    return this;
  }

  /** Whether the item is in its menu. */
  isVisible(): boolean {
    return this.#visible;
  }

  /**
   * Sets the key that picks the item while its window has the focus: "Ctrl+S",
   * "F5", "Alt+Shift+N"; null for none. A key other than F1–F24 needs Ctrl
   * or Alt (the window's text boxes need the rest).
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu
   * System.print(Menu.new("Save").shortcut("ctrl+s").shortcut) //> Ctrl+S
   * ```
   */
  shortcut(value: string | null): this {
    this.#own("shortcut");
    const text = value === null ? "" : value.trim();
    this.#shortcut = text ? parseShortcut(text) : null;
    return this;
  }

  /** The item's shortcut ("Ctrl+S"), or null. */
  getShortcut(): string | null {
    return this.#shortcut;
  }

  /** Keeps any value with the item (a file's path on a Recent item). */
  tag(value: JsonValue): this {
    this.#tag = value;
    return this;
  }

  /** The value kept with the item. */
  getTag(): JsonValue {
    return this.#tag;
  }

  /** Makes the item a separator line (it has no text, check mark or items). */
  separator(on: boolean = true): this {
    if (on && this.#items.length) throw new Error("A menu with items cannot be a separator.");
    this.#separator = on;
    return this;
  }

  /** Whether the item is a separator line. */
  isSeparator(): boolean {
    return this.#separator;
  }

  /** The item's own items (its submenu), in order. */
  items(): Menu[] {
    return this.#items.slice();
  }

  /**
   * Puts `item` in this item's submenu — at the end, or at `index` — taking it
   * from wherever it was.
   */
  add(item: Menu, index?: number): this {
    if (this.#separator) throw new Error("A separator cannot hold menu items.");
    if (item === this || item.#holds(this))
      throw new Error(`${item.#label()} cannot go inside its own submenu.`);
    item.#detach();
    const at =
      index === undefined || !Number.isFinite(index)
        ? this.#items.length
        : Math.max(0, Math.min(this.#items.length, Math.trunc(index)));
    this.#items.splice(at, 0, item);
    item.#parent = this;
    return this;
  }

  /** Takes `item` out of this item's submenu. */
  remove(item: Menu): this {
    if (item.#parent === this) item.#detach();
    return this;
  }

  /** Empties this item's submenu. */
  clear(): this {
    for (const item of this.#items.slice()) item.#detach();
    return this;
  }

  /** The item was picked, or its shortcut pressed. */
  onClick(handler: () => void): this {
    this.#clicks.push(handler);
    return this;
  }

  /** Picks the item from code: its Click handlers run. */
  click(): this {
    for (const fn of this.#clicks.slice()) fn();
    return this;
  }

  /** The item, as text: what it shows. */
  toString(): string {
    return this.#text;
  }

  /** Whether `menu` is somewhere in this item's submenus. */
  #holds(menu: Menu): boolean {
    return this.#items.some((item) => item === menu || item.#holds(menu));
  }

  #own(what: string): void {
    if (this.#separator) throw new Error(`A separator has no ${what}.`);
  }

  #label(): string {
    return this.#text ? `Menu "${this.#text}"` : "The menu";
  }

  #detach(): void {
    const parent = this.#parent;
    if (!parent) return;
    const at = parent.#items.indexOf(this);
    if (at >= 0) parent.#items.splice(at, 1);
    this.#parent = null;
  }

  // Menu rows for this item's items: hidden items left out, separators tidied
  // (none first, last or twice in a row), a submenu wherever an item has
  // visible items of its own.
  #rows(): MenuItem[] {
    const out: MenuItem[] = [];
    for (const item of this.#items) {
      if (!item.#visible) continue;
      if (item.#separator) {
        if (out.length && !out[out.length - 1]!.separator) out.push({ separator: true });
        continue;
      }
      if (item.#items.some((kid) => kid.#visible))
        out.push({
          label: item.#text,
          ...(item.#enabled ? {} : { disabled: true }),
          items: () => item.#rows(),
        });
      else
        out.push({
          label: item.#text,
          ...(item.#checked ? { current: true } : {}),
          ...(item.#enabled ? {} : { disabled: true }),
          ...(item.#shortcut ? { shortcut: item.#shortcut } : {}),
          action: () => item.click(),
        });
    }
    while (out.length && out[out.length - 1]!.separator) out.pop();
    return out;
  }

  // The item under this one whose shortcut is `pressed` and that can be
  // picked — it and every submenu on the way enabled and visible.
  #shortcutItem(pressed: string): Menu | null {
    for (const item of this.#items) {
      if (!item.#visible || !item.#enabled || item.#separator) continue;
      if (item.#shortcut === pressed) return item;
      const inner = item.#shortcutItem(pressed);
      if (inner) return inner;
    }
    return null;
  }
}

/** The engine's rows for `menu`'s items (a pick clicks the item). */
export function menuRows(menu: Menu): MenuItem[] {
  return rowsOf(menu);
}

/** The item under `menu` a key stroke picks, or null. */
export function menuForShortcut(menu: Menu, stroke: ShortcutStroke): Menu | null {
  const pressed = strokeShortcut(stroke);
  return pressed ? shortcutIn(menu, pressed) : null;
}
