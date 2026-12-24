// ColumnBrowser — Miller columns, the NeXT/Finder column browser: a row of
// fixed-width lists, each the contents of the branch picked in the list to
// its left. Filer and the file picker show folders with it; Archiver shows
// an archive's folders. The widget owns the strip: the columns, their rows,
// what is highlighted, keeping unchanged columns (their rows and scroll) as
// the program changes the stack, bringing a new column into view and the
// arrow keys. What each column lists, and what a press means, stay the
// program's: it sets `columns` and answers `onItemPress`/`onFocusRequest`.

import { initializeMobileShell } from "../../../platform/mobile.ts";
import { computed, effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import { ListTypeAhead } from "../list-typeahead.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import type { IconGridKeyInput } from "./icon-grid.ts";
import { ListView } from "./list-view.ts";
import type { ListViewRow } from "./list-view-row.ts";
import { Text } from "./text.ts";
import { type KeyStrokeSample, Widget, accentColor, dangerColor } from "./widget.ts";
import type { WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { itemAt, requiredItem } from "../../../std/array.ts";
import { HandlerSlot, Listeners, uncaptured } from "../listeners.ts";

/** One entry in a column. */
export interface ColumnBrowserItem {
  /** What tells it apart; unique across the browser (a path). */
  readonly id: string;
  /** The row's text. */
  readonly label: string;
  /** It opens a column of its own (a folder): its row ends in a chevron. */
  readonly branch?: boolean;
  /** The arrow keys may land on it (true unless false). */
  readonly landable?: boolean;
  /** Dims the row (an entry that cannot be chosen). */
  readonly muted?: boolean;
  /** The name of the icon before its text. A program that fills its own rows
   *  (`onRowNeeded`) draws its own. */
  readonly icon?: string;
  /** The address of a picture of its own, shown instead of the icon. */
  readonly picture?: string | null;
}

/** One column: the contents of a branch. */
export interface ColumnBrowserColumn {
  /** The branch it shows: the id of an item in the column before it
   *  (the first column's is the root's). */
  readonly id: string;
  /** What it is called, for accessibility. */
  readonly label: string;
  /** Its entries, in order. Passing the same list again keeps its rows. */
  readonly items: readonly ColumnBrowserItem[];
  /** Shown instead of the items when the column could not be listed. */
  readonly error?: string | null;
}

/** A row the browser asks its program to fill (`onRowNeeded`). */
export interface ColumnBrowserRowRequest {
  /** The column it is in. */
  readonly column: string;
  /** The entry it shows. */
  readonly item: ColumnBrowserItem;
  /** Where it is in its column. */
  readonly index: number;
  /** The row to fill: content with `child`, a glyph with `leading`. */
  readonly row: ListViewRow;
}

/** A press on an entry. */
export interface ColumnBrowserItemPress {
  /** The column it is in. */
  readonly column: string;
  /** The entry's id. */
  readonly id: string;
  /** 1 for a click, 2 for a double-click. */
  readonly clickCount: number;
  /** Shift was held. */
  readonly shift: boolean;
  /** Control was held. */
  readonly ctrl: boolean;
  /** Command (macOS) or Windows key was held. */
  readonly meta: boolean;
}

/** A right-click on an entry, a column, or the strip past the last column. */
export interface ColumnBrowserContext {
  /** The column (null past the last one). */
  readonly column: string | null;
  /** The entry (null on a column's empty space). */
  readonly id: string | null;
  /** Its x. */
  readonly x: number;
  /** Its y. */
  readonly y: number;
}

interface BuiltColumn {
  spec: ColumnBrowserColumn;
  box: Box;
  list: ListView<string> | null;
  rows: Map<string, ListViewRow>;
}

/**
 * Next landable entry from `from` (-1: none yet) one step that way, or null
 * when none is left in that direction.
 */
export function columnArrowIndex(
  items: readonly { landable?: boolean }[],
  from: number,
  step: 1 | -1,
): number | null {
  if (!items.length) return null;
  const start = from < 0 ? (step > 0 ? -1 : items.length) : from;
  for (let index = start + step; index >= 0 && index < items.length; index += step) {
    if (requiredItem(items, index).landable !== false) return index;
  }
  return null;
}

/** Viewport/container width (px) below which ColumnBrowser adapts column
 *  widths for single-column / peek drill-down instead of fixed 200px columns. */
const NARROW_WIDTH_PX = 480;

/** The keys the browser works itself (`arrowKeys`). */
const BROWSER_KEYS = [
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Enter",
] as const;

/** A default row's glyph, in pixels. */
const ITEM_ICON = 18;

function itemIcon(item: ColumnBrowserItem): Icon | null {
  if (item.picture)
    return new Icon({ fileImg: item.picture }, { box: ITEM_ICON, icon: ITEM_ICON }).flexNone();
  return item.icon ? new Icon(item.icon).w(ITEM_ICON).h(ITEM_ICON).flexNone() : null;
}

const sameIcon = (a: ColumnBrowserItem, b: ColumnBrowserItem): boolean =>
  a.icon === b.icon && (a.picture ?? null) === (b.picture ?? null);

/** What a default row shows of an entry but its glyph. */
const rowOf = ({ label, branch = false, muted = false }: ColumnBrowserItem): string =>
  JSON.stringify([label, branch, muted]);

/**
 * Miller columns: a row of lists, each the contents of the branch picked in
 * the list before it. The program sets the stack with `columns`, marks what
 * is chosen with `selectedItems`, and hears presses (`onItemPress`). The
 * branches on the way to the last column stay highlighted.
 *
 * @example
 * ```wren
 * import "gui/lists" for ColumnBrowser
 * var browser = ColumnBrowser.new()
 * browser.columns([
 *   {"id": "/", "label": "Root", "items": [{"id": "/docs", "label": "docs", "branch": true}]},
 *   {"id": "/docs", "label": "docs", "items": [{"id": "/docs/a.txt", "label": "a.txt"}]}
 * ])
 * browser.onItemPress {|e| System.print(e.id) }
 * ```
 *
 * @wren-control icon=column-browser size=400x200 min=120x60 event=ItemPress
 * @wren-category Lists
 */
export class ColumnBrowser extends Widget {
  #width = 200;
  #containerWidth: number | null = null;
  #built: BuiltColumn[] = [];
  readonly #specs = signal<readonly ColumnBrowserColumn[]>([]);
  readonly #selected = signal<ReadonlySet<string>>(new Set());
  #focused: string | null = null;
  #arrowKeys = false;
  #keysWired = false;
  readonly #typeAhead = new ListTypeAhead();
  /** The entries a program filled rows for, each with a number of its own. */
  readonly #numbers = new WeakMap<ColumnBrowserItem, number>();
  #lastNumber = 0;
  readonly #rowNeeded = new HandlerSlot<(request: ColumnBrowserRowRequest) => void>();
  readonly #pressCallbacks = new Listeners<(press: ColumnBrowserItemPress) => void>();
  readonly #columnPressCallbacks = new Listeners<(column: string) => void>();
  readonly #contextCallbacks = new Listeners<(context: ColumnBrowserContext) => void>();
  readonly #focusCallbacks = new Listeners<(id: string) => void>();
  // Highlighted: the chosen entries, and every branch whose column is open.
  readonly #highlighted = computed(() => {
    const on = new Set(this.#selected.get());
    for (const spec of this.#specs.get().slice(1)) on.add(spec.id);
    return on;
  });

  /** An empty browser. */
  constructor() {
    super("box");
    this.flexRow()
      .items("stretch")
      .grow()
      .minH(0)
      .minW(0)
      .scrollX()
      .onRightClick((event) => {
        for (const callback of this.#contextCallbacks.values())
          callback({ column: null, id: null, x: event.x, y: event.y });
        return { type: "consume" };
      });
    this.onResize((event) => {
      if (event.id !== this.id || !(event.width > 0)) return;
      this.#setContainerWidth(event.width);
    });
    this.afterMount(() => {
      if (this.#containerWidth === null && initializeMobileShell()) {
        const width = this.environment?.services.geometry.read().width ?? 0;
        if (width > 0) this.#setContainerWidth(width);
      }
    });
    this.own(() => {
      for (const column of this.#built) column.box.dispose();
      this.#built = [];
    });
  }

  /** The width of every column (200 by default). */
  columnWidth(px: number): this {
    this.#width = px;
    this.#syncColumnWidths();
    return this;
  }

  /** The width of every column, in pixels. */
  getColumnWidth(): number {
    return this.#width;
  }

  /** @internal The rendered width currently applied to each column (clamped on
   *  narrow viewports below 480px so the active column fits cleanly). */
  _effectiveColumnWidth(): number {
    return this.#effectiveColumnWidth();
  }

  #effectiveColumnWidth(columnCount = this.#built.length): number {
    const containerW = this.#containerWidth;
    if (containerW !== null && containerW > 0 && containerW < NARROW_WIDTH_PX) {
      return Math.max(1, Math.floor(columnCount <= 1 ? containerW : containerW * 0.85));
    }
    return this.#width;
  }

  #setContainerWidth(width: number): void {
    const prevNarrow = this.#containerWidth !== null && this.#containerWidth < NARROW_WIDTH_PX;
    this.#containerWidth = width;
    this.#syncColumnWidths();
    const nowNarrow = width < NARROW_WIDTH_PX;
    if (nowNarrow && (!prevNarrow || this.#built.length > 0)) {
      const last = this.#built.at(-1);
      if (last) this.#reveal(last.box);
    }
  }

  #syncColumnWidths(): void {
    const width = this.#effectiveColumnWidth();
    for (const column of this.#built) column.box.w(width);
  }

  /**
   * Sets the stack of columns, left to right (null: none). A column whose id stays where
   * it was keeps its scroll, and the rows of the entries that did not change.
   * A new last column scrolls into view.
   *
   * @wren-design label=Columns row=formula
   */
  columns(value: readonly ColumnBrowserColumn[] | null): this {
    // A change, not a read: a binding's effect must follow only its columns.
    untrack(() => {
      this.#setColumns(value ?? []);
    });
    return this;
  }

  /** Follows a signal of the stack of columns (see `columns`). */
  bindColumns(value: ReadSignal<readonly ColumnBrowserColumn[]>): this {
    return this.own(effect(() => this.columns(value.get())));
  }

  #setColumns(value: readonly ColumnBrowserColumn[]): void {
    const previous = this.#built;
    const next = value.map((spec, i) => {
      const existing = itemAt(previous, i);
      if (existing && existing.spec.id === spec.id) {
        const before = existing.spec;
        const sameError = (before.error ?? null) === (spec.error ?? null);
        existing.spec = spec;
        // (One with an error shows only that.)
        if (sameError && (spec.error || before.items === spec.items)) return existing;
        if (sameError && existing.list) this.#update(existing, existing.list, before.items);
        else this.#fill(existing);
        return existing;
      }
      const column = this.#create(spec);
      this.#fill(column);
      return column;
    });
    const added = next.length > 0 && next[next.length - 1] !== previous[next.length - 1];
    this.#built = next;
    this.#specs.set(value);
    this.#syncColumnWidths();
    this.replaceChildren(next.map((column) => column.box));
    for (const column of previous) if (!next.includes(column)) column.box.dispose();
    if (added) this.#reveal(requiredItem(next, next.length - 1).box);
  }

  /** Gives a column's list the entries there are now. Only the rows of those that
   *  are not as they were are filled again. */
  #update(
    column: BuiltColumn,
    list: ListView<string>,
    before: readonly ColumnBrowserItem[],
  ): void {
    const rows = new Map(column.rows);
    this.#give(column, list);
    if (this.#rowNeeded.get()) return;
    // A new glyph alone is drawn in the row there is.
    const was = new Map(before.map((item) => [item.id, item]));
    for (const item of column.spec.items) {
      const old = was.get(item.id);
      const row = rows.get(item.id);
      if (old && row && row === column.rows.get(item.id) && !sameIcon(item, old))
        row.leading(itemIcon(item));
    }
  }

  #give({ spec }: BuiltColumn, list: ListView<string>): void {
    const isFilled = Boolean(this.#rowNeeded.get());
    list.keys(
      spec.items.map(({ id }) => id),
      spec.items.map((item) => (isFilled ? this.#numberOf(item) : rowOf(item))),
    );
  }

  #numberOf(item: ColumnBrowserItem): string {
    const number = this.#numbers.get(item) ?? ++this.#lastNumber;
    this.#numbers.set(item, number);
    return String(number);
  }

  /** The stack of columns. */
  getColumns(): readonly ColumnBrowserColumn[] {
    return this.#specs.get();
  }

  /**
   * Marks the chosen entries (highlighted, like the open branches).
   *
   * @wren-design label=Selected_Items row=formula
   */
  selectedItems(ids: readonly string[] | null): this {
    this.#selected.set(new Set(ids ?? []));
    return this;
  }

  /** Follows a signal of the chosen entries (see `selectedItems`). */
  bindSelectedItems(ids: ReadSignal<readonly string[]>): this {
    return this.own(effect(() => this.selectedItems(ids.get())));
  }

  /** The chosen entries (`selectedItems`). */
  getSelectedItems(): string[] {
    return [...this.#selected.get()];
  }

  /**
   * The entry the arrow keys move from (null: none yet).
   *
   * @wren-design label=Focused_Item row=formula
   */
  focusedItem(id: string | null): this {
    this.#focused = id;
    return this;
  }

  /** Follows a signal of the entry the arrow keys move from (see `focusedItem`). */
  bindFocusedItem(id: ReadSignal<string | null>): this {
    return this.own(effect(() => this.focusedItem(id.get())));
  }

  /** The entry the arrow keys move from. */
  getFocusedItem(): string | null {
    return this.#focused;
  }

  /**
   * Fills each row as the program's own: the browser hands it the row
   * (`e.row`) and the entry it shows. The browser draws the chevron, the
   * highlight and the muted dimming; without a handler a row shows its label.
   * An entry that `columns` gives again as the same object keeps its row;
   * another object with its id has the row filled again.
   */
  onRowNeeded(handler: (request: ColumnBrowserRowRequest) => void): this {
    this.#rowNeeded.set(handler);
    uncaptured(() => {
      for (const column of this.#built) this.#fill(column);
    });
    return this;
  }

  /**
   * The user pressed an entry (`e.clickCount` 2 for a double-click).
   *
   * @wren-design
   */
  onItemPress(handler: (press: ColumnBrowserItemPress) => void): this {
    this.#pressCallbacks.add(handler);
    return this;
  }

  /**
   * The user pressed a column's empty space: the id of its branch.
   *
   * @wren-design
   */
  onColumnPress(handler: (column: string) => void): this {
    this.#columnPressCallbacks.add(handler);
    return this;
  }

  /**
   * The user right-clicked an entry, a column or past the last column.
   *
   * @wren-design
   */
  onContextMenu(handler: (context: ColumnBrowserContext) => void): this {
    this.#contextCallbacks.add(handler);
    return this;
  }

  /**
   * An arrow key moved to an entry (`handleKey`); the program focuses it.
   *
   * @wren-design
   */
  onFocusRequest(handler: (id: string) => void): this {
    this.#focusCallbacks.add(handler);
    return this;
  }

  /**
   * Lets the browser work its own keys while it has the focus: the arrows,
   * Home, End, Page Up, Page Down and typing a name move from the focused
   * entry (`onFocusRequest`), and Enter opens it, as a double-click does
   * (`onItemPress` with a `clickCount` of 2). The browser is then one stop of
   * the Tab key. Off by default, for a program that passes the keys on itself
   * (`handleKey`).
   *
   * @wren-design label=Arrow_Keys
   */
  arrowKeys(on = true): this {
    // The handler comes with the first use: a widget with one takes plain keys
    // from its window's commands.
    if (on && !this.#keysWired) {
      this.#keysWired = true;
      this.focusStop().onKeyStroke((sample) => this.#ownKey(sample));
    }
    this.#arrowKeys = on;
    return this.localKeys(on ? BROWSER_KEYS : []);
  }

  /** Whether the browser works its own keys (`arrowKeys`). */
  isArrowKeys(): boolean {
    return this.#arrowKeys;
  }

  #ownKey(sample: KeyStrokeSample): WidgetEventResponse {
    if (!this.#arrowKeys || sample.kind !== "down" || sample.inText || sample.composing)
      return { type: "ignored" };
    const { key, alt, ctrl, meta, shift } = sample;
    const id = this.#focused;
    if (key === "Enter" && !alt && !ctrl && !meta && !shift && id !== null) {
      const column = this.#built.find((c) => c.spec.items.some((item) => item.id === id));
      if (!column || !this.#pressCallbacks.size) return { type: "ignored" };
      const press = { column: column.spec.id, id, clickCount: 2, shift, ctrl, meta };
      for (const callback of this.#pressCallbacks.values()) callback(press);
      return { type: "consume" };
    }
    const used = this.handleKey({
      key,
      altKey: alt,
      ctrlKey: ctrl,
      metaKey: meta,
      shiftKey: shift,
    });
    return used ? { type: "consume" } : { type: "ignored" };
  }

  /**
   * Moves with an arrow key from the focused entry: Up and Down within its
   * column, Right into the column it opened, Left back to its branch. True
   * when the key was one the browser uses.
   */
  handleKey(input: IconGridKeyInput): boolean {
    if (input.metaKey || input.ctrlKey || input.altKey) return false;
    const built = this.#built;
    const f = this.#focused;
    const index = f ? built.findIndex((column) => column.spec.items.some((i) => i.id === f)) : -1;
    const column = index >= 0 ? itemAt(built, index) : itemAt(built, 0);
    if (!column) return false;
    const move = (target: BuiltColumn, id: string | undefined) => {
      if (!id) return;
      for (const callback of this.#focusCallbacks.values()) callback(id);
      this.#revealRow(target, id);
    };
    const firstLandable = (target: BuiltColumn) => {
      const to = columnArrowIndex(target.spec.items, -1, 1);
      return to === null ? undefined : target.spec.items[to]?.id;
    };
    if (input.key === "ArrowDown" || input.key === "ArrowUp") {
      const at = f ? column.spec.items.findIndex((item) => item.id === f) : -1;
      const to = columnArrowIndex(column.spec.items, at, input.key === "ArrowDown" ? 1 : -1);
      if (to !== null) move(column, column.spec.items[to]?.id);
      return true;
    }
    if (input.key === "Home" || input.key === "End") {
      const from = input.key === "Home" ? -1 : column.spec.items.length;
      const to = columnArrowIndex(column.spec.items, from, input.key === "Home" ? 1 : -1);
      if (to !== null) move(column, column.spec.items[to]?.id);
      return true;
    }
    if (input.key === "PageUp" || input.key === "PageDown") {
      const at = f ? column.spec.items.findIndex((item) => item.id === f) : -1;
      const height = column.list?.lifecycle === "mounted" ? column.list.measure().height : 240;
      const page = Math.max(1, Math.floor(height / 24));
      const delta = input.key === "PageDown" ? 1 : -1;
      let to = Math.max(0, Math.min(column.spec.items.length - 1, at + delta * page));
      while (to >= 0 && to < column.spec.items.length && column.spec.items[to]?.landable === false)
        to += delta;
      if (to >= 0 && to < column.spec.items.length) move(column, column.spec.items[to]?.id);
      return true;
    }
    if (input.key.length === 1 && !input.shiftKey && /\S/.test(input.key)) {
      const items = column.spec.items;
      const at = f ? items.findIndex((item) => item.id === f) : -1;
      const to = this.#typeAhead.find(
        input.key,
        items,
        at,
        (item) => item.label,
        (item) => item.landable !== false,
      );
      if (to < 0) return false;
      move(column, items[to]?.id);
      return true;
    }
    if (input.key === "ArrowRight") {
      if (!f || index < 0) {
        move(column, firstLandable(column));
        return true;
      }
      const opened = itemAt(built, index + 1);
      if (opened && opened.spec.id === f) move(opened, firstLandable(opened));
      return true;
    }
    if (input.key === "ArrowLeft") {
      if (index > 0) move(requiredItem(built, index - 1), column.spec.id);
      return true;
    }
    return false;
  }

  /** Scrolls an entry's row into view. */
  revealItem(id: string): this {
    for (const column of this.#built) {
      this.#revealRow(column, id);
    }
    return this;
  }

  /** The row showing an entry, once built (a program wires file drags on it). */
  itemWidget(id: string): Widget | null {
    for (const column of this.#built) {
      const row = column.rows.get(id);
      if (row) return row;
    }
    return null;
  }

  /** The column showing a branch (a program makes it a drop target). */
  columnWidget(id: string): Widget | null {
    return this.#built.find((column) => column.spec.id === id)?.box ?? null;
  }

  #revealRow(column: BuiltColumn, id: string): void {
    const row = column.rows.get(id);
    if (row?.lifecycle === "mounted") {
      row.scrollIntoView("nearest");
      return;
    }
    const index = column.spec.items.findIndex((item) => item.id === id);
    if (index >= 0 && column.list) {
      if (column.list.lifecycle === "mounted") column.list.scrollToIndex(index);
      else
        this.afterMount(() => {
          if (column.list?.lifecycle === "mounted") column.list.scrollToIndex(index);
        });
    }
  }

  #create(spec: ColumnBrowserColumn): BuiltColumn {
    const box = widgetKernel(
      new Box()
        .flexCol()
        .flexNone()
        .w(this.#effectiveColumnWidth())
        .minH(0)
        .padY(2)
        .scrollY()
        .thinScrollbar()
        .borderRight(accentColor(0.2)),
    )
      .semantics({ role: "list" })
      .ariaLabel(spec.label);
    const column: BuiltColumn = { spec, box, list: null, rows: new Map() };
    // A column's empty space: rows consume their own presses.
    box.onClick(() => {
      for (const callback of this.#columnPressCallbacks.values()) callback(column.spec.id);
    });
    box.onRightClick((event) => {
      for (const callback of this.#contextCallbacks.values())
        callback({ column: column.spec.id, id: null, x: event.x, y: event.y });
      return { type: "consume" };
    });
    return column;
  }

  #fill(column: BuiltColumn): void {
    const old = [...column.box.childNodes];
    column.rows.clear();
    const { spec } = column;
    const list = spec.error ? null : new ListView<string>().noBorder().picking(false);
    if (spec.items.length > 100) list?.virtual({ estimateSize: 24 });
    if (list) {
      list
        .onRowNeeded(({ index, row }) => {
          const item = itemAt(column.spec.items, index);
          if (item) this.#buildRow(column, item, index, row);
        })
        .thinScrollbar()
        .grow()
        .minH(0);
      this.#give(column, list);
    }
    const body =
      list ??
      new Text()
        .style("inline")
        .p(8)
        .foreground(dangerColor())
        .uiFont()
        .selectable()
        .normalWhitespace()
        .text(spec.error ?? "");
    column.list = list;
    column.box.replaceChildren([body]);
    for (const node of old) node.dispose();
  }

  #buildRow(column: BuiltColumn, item: ColumnBrowserItem, index: number, row: ListViewRow): void {
    const columnId = column.spec.id;
    widgetKernel(
      row
        .trailing(
          item.branch ? new Icon("chevron-right").w(12).h(12).flexNone().opacity(0.6) : null,
        )
        .bindSelected({ get: () => this.#highlighted.get().has(item.id) })
        .padY(2)
        .padX(6)
        .gap(6)
        .cursor("default"),
    )
      .semantics({ role: "listitem" })
      .ariaLabel(item.label);
    if (item.muted) row.opacity(0.45);
    column.rows.set(item.id, row);
    row.own(() => {
      if (column.rows.get(item.id) === row) column.rows.delete(item.id);
    });
    row.onClick((sample) => {
      const press: ColumnBrowserItemPress = {
        column: columnId,
        id: item.id,
        clickCount: sample.clickCount,
        shift: sample.shift,
        ctrl: sample.ctrl,
        meta: sample.meta,
      };
      for (const callback of this.#pressCallbacks.values()) callback(press);
      return { type: "consume" };
    });
    row.onRightClick((event) => {
      for (const callback of this.#contextCallbacks.values())
        callback({ column: columnId, id: item.id, x: event.x, y: event.y });
      return { type: "consume" };
    });
    if (this.#rowNeeded.get()) this.#rowNeeded.get()?.({ column: columnId, item, index, row });
    else
      row
        .leading(itemIcon(item))
        .child(new Text(item.label).style("inline").grow().minW(0).nowrap().ellipsis());
  }

  // Scroll a freshly added column into view once the renderer has it.
  #reveal(widget: Widget): void {
    const run = () => {
      if (this.lifecycle === "disposed" || widget.lifecycle !== "mounted") return;
      try {
        widget.scrollIntoView("nearest");
      } catch {
        // headless renderer without scroll-into-view support
      }
    };
    const scheduler = this.environment?.services.scheduler;
    if (scheduler) {
      scheduler.frame(run);
      return;
    }
    setTimeout(run, 0);
  }
}
