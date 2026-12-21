// ColumnBrowser — Miller columns, the NeXT/Finder column browser: a row of
// fixed-width lists, each the contents of the branch picked in the list to
// its left. Filer and the file picker show folders with it; Archiver shows
// an archive's folders. The widget owns the strip: the columns, their rows,
// what is highlighted, keeping unchanged columns (their rows and scroll) as
// the program changes the stack, bringing a new column into view and the
// arrow keys. What each column lists, and what a press means, stay the
// program's: it sets `columns` and answers `onItemPress`/`onFocusRequest`.

import { requiredValue } from "../invariant.ts";
import { initializeMobileShell } from "../../../platform/mobile.ts";
import { computed, signal } from "../../../std/signal.ts";
import { ListTypeAhead } from "../list-typeahead.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import type { IconGridKeyInput } from "./icon-grid.ts";
import { ListView } from "./list-view.ts";
import type { ListViewRow } from "./list-view-row.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, dangerColor } from "./widget.ts";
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
  readonly #typeAhead = new ListTypeAhead();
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
   * Sets the stack of columns, left to right. A column whose id stays where
   * it was keeps its rows and scroll; it is filled again only when its items
   * or error change. A new last column scrolls into view.
   */
  columns(value: readonly ColumnBrowserColumn[]): this {
    const previous = this.#built;
    const next = value.map((spec, i) => {
      const existing = itemAt(previous, i);
      if (existing && existing.spec.id === spec.id) {
        const refill =
          existing.spec.items !== spec.items ||
          (existing.spec.error ?? null) !== (spec.error ?? null);
        existing.spec = spec;
        if (refill) this.#fill(existing);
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
    return this;
  }

  /** The stack of columns. */
  getColumns(): readonly ColumnBrowserColumn[] {
    return this.#specs.get();
  }

  /** Marks the chosen entries (highlighted, like the open branches). */
  selectedItems(ids: readonly string[]): this {
    this.#selected.set(new Set(ids));
    return this;
  }

  /** The chosen entries (`selectedItems`). */
  getSelectedItems(): string[] {
    return [...this.#selected.get()];
  }

  /** The entry the arrow keys move from (null: none yet). */
  focusedItem(id: string | null): this {
    this.#focused = id;
    return this;
  }

  /** The entry the arrow keys move from. */
  getFocusedItem(): string | null {
    return this.#focused;
  }

  /**
   * Fills each row as the program's own: the browser hands it the row
   * (`e.row`) and the entry it shows. The browser draws the chevron, the
   * highlight and the muted dimming; without a handler a row shows its label.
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
    const body = spec.error
      ? new Text()
          .style("inline")
          .p(8)
          .foreground(dangerColor())
          .uiFont()
          .selectable()
          .normalWhitespace()
          .text(spec.error)
      : requiredValue(list, "column-browser.ts: expected list")
          .onRowNeeded(({ index, row }) => {
            const item = itemAt(spec.items, index);
            if (item) this.#buildRow(column, item, index, row);
          })
          .rows(spec.items.map((item) => ({ id: item.id, label: item.label })))
          .thinScrollbar()
          .grow()
          .minH(0);
    column.list = body instanceof ListView ? body : null;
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
    else row.child(new Text(item.label).style("inline").grow().minW(0).nowrap().ellipsis());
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
