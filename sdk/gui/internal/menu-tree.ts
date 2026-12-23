// Menu — a menu as a retained tree of items: what a program builds, changes
// while it runs (text, a check mark, a disabled or hidden item, a submenu's
// items) and pops up (ToolButton.menu, Window.popupMenu). The tree is
// observable: an open menu follows a change at once, so a check mark bound
// to a signal, or items filled in from `onOpen` (a script's handler runs in
// its own thread, a moment after the menu opened), show without reopening.
//
// An item sits in at most one submenu: adding it elsewhere moves it. The
// menu engine (../menu.ts) draws it; `menuRows` turns a tree into the
// engine's rows, and `menuOpening`/`watchMenu` are the engine's open and
// change hooks — plumbing for the window system and embedders, not program
// API.

import { observeActionFailure } from "./action-completion.ts";
import { requiredItem } from "../../std/array.ts";
import type { Color } from "../../std/color.ts";
import type { JsonValue } from "../../std/json-value.ts";
import { effect, type ReadSignal } from "../../std/signal.ts";
import type { MenuItem, MenuSource } from "./menu-engine.ts";
import { Listeners } from "./listeners.ts";

let rowsOf: (menu: Menu) => MenuItem[];
let openingOf: (menu: Menu) => void;
let watchOf: (menu: Menu, fn: () => void) => () => void;
let paletteOf: (menu: Menu) => boolean;
let opensOf: (menu: Menu) => boolean;
let showOf: (item: Menu, submenu: Menu | null) => void;

/** How a checkable item shows its state: a check mark, or a radio dot (one
 *  of a set of choices). */
export type MenuIndicator = "check" | "radio";

/**
 * A menu item — and, through its items, a menu: text, a check mark, a
 * key hint, a submenu. Click handlers run when the user picks it. Build one
 * in code and pop it up with a window's `popupMenu(menu)`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Menu
 * var edit = Menu.new("Edit")
 * var copy = Menu.new("Copy").shortcutHint("Ctrl+C").onClick {|e| System.print("copied") }
 * edit.add(copy).add(Menu.new().separator()).add(Menu.new("Select All"))
 * System.print(edit.items().count) //> 3
 * System.print(copy.shortcutHint) //> Ctrl+C
 * ```
 */
export class Menu {
  static {
    rowsOf = (menu) => menu.#source().#rows();
    openingOf = (menu) => {
      for (const fn of menu.#source().#opens.snapshot()) fn();
    };
    watchOf = (menu, fn) => {
      const source = menu.#source();
      source.#watchers.add(fn);
      return () => void source.#watchers.delete(fn);
    };
    paletteOf = (menu) => menu.#palette;
    opensOf = (menu) => menu.#shows !== null || menu.#opens.size > 0;
    showOf = (item, submenu) => {
      item.#shows = submenu;
      item.#submenuChanged();
    };
  }
  #text: string;
  #checked = false;
  #enabled = true;
  #visible = true;
  #hint: string | null = null;
  #tag: JsonValue = null;
  #separator = false;
  #header = false;
  #icon: string | null = null;
  #trailingIcon: string | null = null;
  #swatch: Color | null = null;
  #indicator: MenuIndicator | null = null;
  #keepOpen = false;
  #palette = true;
  readonly #items: Menu[] = [];
  /** The menu this item opens in place of items of its own. */
  #shows: Menu | null = null;
  #parent: Menu | null = null;
  readonly #clicks = new Listeners<() => unknown>();
  readonly #opens = new Listeners<() => void>();
  readonly #watchers = new Set<() => void>();
  /** Whether the menu this item sits in last drew it as a submenu. */
  #drawnAsSubmenu = false;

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
    this.#changed();
    return this;
  }

  /** What the item shows. */
  getText(): string {
    return this.#text;
  }

  /** `text()` that follows a signal (for as long as the code that made the
   *  item lives — a view's bindings end with the view). */
  bindText(value: ReadSignal<string>): this {
    effect(() => this.text(value.get()));
    return this;
  }

  /** Shows or clears the item's check mark. */
  checked(value: boolean): this {
    this.#own("checked");
    this.#checked = value;
    this.#changed();
    return this;
  }

  /** Whether the item shows a check mark. */
  isChecked(): boolean {
    return this.#checked;
  }

  /** `checked()` that follows a signal: an open menu shows the change. */
  bindChecked(value: ReadSignal<boolean>): this {
    effect(() => this.checked(value.get()));
    return this;
  }

  /**
   * Shows the item's state as a check mark or, for one of a set of choices, a
   * radio dot; null (the default) draws a check mark only while checked.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu
   * var dark = Menu.new("Dark").indicator("radio").checked(true)
   * System.print(dark.indicator) //> radio
   * ```
   */
  indicator(value: MenuIndicator | null): this {
    this.#own("indicator");
    this.#indicator = value;
    this.#changed();
    return this;
  }

  /** How the item shows its state, or null. */
  getIndicator(): MenuIndicator | null {
    return this.#indicator;
  }

  /** Lets the item be picked, or greys it out. */
  enabled(value: boolean): this {
    this.#own("enabled");
    this.#enabled = value;
    this.#changed();
    return this;
  }

  /** Whether the item can be picked. */
  isEnabled(): boolean {
    return this.#enabled;
  }

  /** `enabled()` that follows a signal. */
  bindEnabled(value: ReadSignal<boolean>): this {
    effect(() => this.enabled(value.get()));
    return this;
  }

  /** Puts the item in its menu, or leaves it out. A hidden menu can still
   *  pop up its own items. */
  visible(value: boolean): this {
    this.#own("visible");
    this.#visible = value;
    this.#changed();
    return this;
  }

  /** Whether the item is in its menu. */
  isVisible(): boolean {
    return this.#visible;
  }

  /** `visible()` that follows a signal. */
  bindVisible(value: ReadSignal<boolean>): this {
    effect(() => this.visible(value.get()));
    return this;
  }

  /** Sets the glyph before the item's text (an icon name, "save"); null for none. */
  icon(name: string | null): this {
    this.#own("icon");
    this.#icon = name ? name.replace(/^px-/, "") : null;
    this.#changed();
    return this;
  }

  /** The glyph before the item's text, or null. */
  getIcon(): string | null {
    return this.#icon;
  }

  /** Sets a dim glyph at the item's end (a star on the default choice); null for none. */
  trailingIcon(name: string | null): this {
    this.#own("trailingIcon");
    this.#trailingIcon = name ? name.replace(/^px-/, "") : null;
    this.#changed();
    return this;
  }

  /** The glyph at the item's end, or null. */
  getTrailingIcon(): string | null {
    return this.#trailingIcon;
  }

  /** Shows a colour chip before the item's text (a colour choice) in place of a glyph; null for none. */
  swatch(color: Color | null): this {
    this.#own("swatch");
    this.#swatch = color;
    this.#changed();
    return this;
  }

  /** The item's colour chip, or null. */
  getSwatch(): Color | null {
    return this.#swatch;
  }

  /** Keeps the menu open when the item is picked (a setting to try in place). */
  keepOpen(on: boolean = true): this {
    this.#keepOpen = on;
    this.#changed();
    return this;
  }

  /** Whether picking the item leaves the menu open. */
  isKeepOpen(): boolean {
    return this.#keepOpen;
  }

  /**
   * Makes the item a caption heading the items under it (not pickable).
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu
   * var m = Menu.new().add(Menu.new("Appearance").header()).add(Menu.new("Light"))
   * System.print(m.items()[0].isHeader()) //> true
   * ```
   */
  header(on: boolean = true): this {
    if (on && this.#items.length) throw new Error("A menu with items cannot be a header.");
    this.#header = on;
    this.#changed();
    return this;
  }

  /** Whether the item is a caption. */
  isHeader(): boolean {
    return this.#header;
  }

  /** Lists the item (and its submenu) in a window's command palette, or
   *  leaves it out (true by default; a Recent Files submenu is data, not
   *  commands). */
  inCommandPalette(on: boolean): this {
    this.#palette = on;
    return this;
  }

  /** Whether the item is listed in a command palette. */
  isInCommandPalette(): boolean {
    return this.#palette;
  }

  /** Shows a key that runs the same command, as display text ("⇧⌘Z",
   *  "Ctrl+Shift+F8") — a hint only: the key is bound where the command is
   *  (a window's keymap), not by the item. */
  shortcutHint(hint: string | null): this {
    this.#own("shortcutHint");
    this.#hint = hint || null;
    this.#changed();
    return this;
  }

  /** The item's shortcut hint, or null. */
  getShortcutHint(): string | null {
    return this.#hint;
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
    this.#changed();
    return this;
  }

  /** Whether the item is a separator line. */
  isSeparator(): boolean {
    return this.#separator;
  }

  /** The item's own items (its submenu), in order. */
  items(): Menu[] {
    return this.#source().#items.slice();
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
    item.#drawnAsSubmenu = item.#isSubmenu();
    this.#listChanged();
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

  /**
   * Makes `items` this item's submenu, in order (taking each from wherever
   * it was) — what an `onOpen` that rebuilds its menu calls.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu
   * var m = Menu.new().replaceItems([Menu.new("Cut"), Menu.new("Copy")])
   * System.print(m.items().count) //> 2
   * ```
   */
  replaceItems(items: readonly Menu[]): this {
    this.clear();
    for (const item of items) this.add(item);
    return this;
  }

  /**
   * The item's submenu is about to show (or the menu, when it is the one a
   * button or `popupMenu` opens): fill or update it now. A change made here
   * — or at any time while the menu is open — shows at once.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Menu
   * var recent = Menu.new("Recent")
   * recent.onOpen {|e|
   *   recent.clear()
   *   recent.add(Menu.new("notes.txt"))
   * }
   * ```
   */
  onOpen(handler: () => void): this {
    this.#opens.add(handler);
    this.#submenuChanged();
    return this;
  }

  /** The item was picked. */
  onClick(handler: () => unknown): this {
    this.#clicks.add(handler);
    return this;
  }

  /** Picks the item from code: its Click handlers run. */
  click(): this {
    for (const fn of this.#clicks.values()) {
      observeActionFailure(Promise.resolve(fn()), "[menu] action rejected:");
    }
    return this;
  }

  /** Keep asynchronous command completion available to the host action. */
  #invoke(): void | Promise<void> {
    const pending: unknown[] = [];
    for (const fn of this.#clicks.values()) {
      try {
        const result: unknown = fn();
        if (result !== undefined) pending.push(result);
      } catch (error) {
        // Retain work already admitted before a later synchronous failure.
        // Preserve the original worker, host callback, or retirement failure identity for its owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        pending.push(Promise.reject(error));
        break;
      }
    }
    if (pending.length) {
      const completion = Promise.allSettled(pending).then((results) => {
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      // A menu click may have no awaiting caller. Observe failure as main's
      // fluent click() does, while returning the original completion to owners.
      observeActionFailure(completion, "[menu] action rejected:");
      return completion;
    }
  }

  /** The item, as text: what it shows. */
  toString(): string {
    return this.#text;
  }

  /** The menu whose items this one opens: itself, unless it shows another. */
  #source(): Menu {
    return this.#shows ?? this;
  }

  /** Whether it opens a submenu: it has items to show, or is filled as it opens. */
  #isSubmenu(): boolean {
    return this.#shows !== null || this.#opens.size > 0 || this.#items.some((kid) => kid.#visible);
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
    parent.#listChanged();
  }

  // An item's own look changed: the menu it sits in redraws its row (and
  // that menu's own row, if the change made it, or stopped it being, a
  // submenu — a first visible item, the last one hidden).
  #changed(): void {
    const parent = this.#parent;
    if (!parent) return;
    parent.#notify();
    parent.#submenuChanged();
  }

  // Its items changed: its open submenu redraws. Its row redraws only when it
  // became, or stopped being, a submenu — an item that fills itself as it
  // opens must not redraw the menu that is opening it.
  #listChanged(): void {
    this.#notify();
    this.#submenuChanged();
  }

  #submenuChanged(): void {
    const now = this.#isSubmenu();
    if (now === this.#drawnAsSubmenu) return;
    this.#drawnAsSubmenu = now;
    const parent = this.#parent;
    if (parent) parent.#notify();
  }

  #notify(): void {
    for (const fn of this.#watchers) fn();
  }

  // Menu rows for this item's items: hidden items left out, separators tidied
  // (none first, last or twice in a row), a submenu wherever an item has
  // visible items of its own.
  #rows(): MenuItem[] {
    const out: MenuItem[] = [];
    for (const item of this.#items) {
      if (!item.#visible) continue;
      if (item.#separator) {
        if (out.length && !requiredItem(out, out.length - 1).separator)
          out.push({ separator: true });
        continue;
      }
      if (item.#header) {
        out.push({ header: item.#text });
        continue;
      }
      const look: MenuItem = {
        label: item.#text,
        ...(item.#icon ? { iconName: item.#icon } : {}),
        ...(item.#swatch && !item.#icon ? { swatch: item.#swatch } : {}),
        ...(item.#trailingIcon ? { trailingIconName: item.#trailingIcon } : {}),
        ...(item.#enabled ? {} : { disabled: true }),
        ...(item.#palette ? {} : { noPalette: true }),
      };
      // A submenu: an item with items, or one that fills itself on open.
      if (item.#isSubmenu()) out.push({ ...look, items: item });
      else {
        const row: MenuItem = {
          ...look,
          ...(item.#checked ? { current: true } : {}),
          ...(item.#indicator ? { indicator: item.#indicator } : {}),
          ...(item.#hint ? { shortcut: item.#hint } : {}),
          ...(item.#keepOpen ? { keepOpen: true } : {}),
          // An item nothing listens to runs nothing (a palette leaves it out).
        };
        if (item.#clicks.size) {
          const action: MenuItem["action"] = () => item.#invoke();
          row.action = action;
        }
        out.push(row);
      }
    }
    while (out.length && requiredItem(out, out.length - 1).separator) out.pop();
    return out;
  }
}

/** The engine's rows for `menu`'s items (a pick clicks the item). */
export function menuRows(menu: Menu): MenuItem[] {
  return rowsOf(menu);
}

/** Runs `menu`'s Open handlers: the engine calls it just before reading
 *  the rows of a menu it is about to show. */
export function menuOpening(menu: Menu): void {
  openingOf(menu);
}

/** Makes `item` open `submenu` in place of items of its own (null: its own
 *  again). The submenu stays one menu however many items open it: its Open
 *  handlers fill it, and an open level follows what is put in it, whenever
 *  that comes (a program in a worker fills it a moment later). */
export function showSubmenu(item: Menu, submenu: Menu | null): void {
  showOf(item, submenu);
}

/** Calls `fn` whenever what `menu` shows changes (its items, or one of
 *  their looks); returns the unsubscribe. */
export function watchMenu(menu: Menu, fn: () => void): () => void {
  return watchOf(menu, fn);
}

/** Whether `menu` belongs in a command palette. */
export function menuInPalette(menu: Menu): boolean {
  return paletteOf(menu);
}

/** Whether opening this menu calls program code. */
export function menuHasOpenHandler(menu: Menu): boolean {
  return opensOf(menu);
}

/** The rows any menu source gives as it opens (a tree's Open handlers run
 *  first) — the command palette's walk, and tests. */
export async function sourceRows(source: MenuSource): Promise<MenuItem[]> {
  if (source instanceof Menu) {
    menuOpening(source);
    return menuRows(source);
  }
  return typeof source === "function" ? await source() : source;
}
