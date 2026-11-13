// Retained Repeater widget (F16.5): a flow container of rows with the
// single-select list contract (one Tab stop, roving selection, Enter
// activates) over ARBITRARY row widgets. It knows only rows: what a row is
// made of, and which item it stands for, is its caller's (a program's `each`
// block, or Wrench's row template over `WrenchRepeat_`).

import { Style } from "../style.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
  type ListNavigationKey,
} from "../list-navigation.ts";
import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Widget } from "./widget.ts";
import { RepeaterRow, dressRepeaterRow, makeRepeaterRow } from "./repeater-row.ts";

/** Which way a Repeater stacks its rows. */
export type RepeaterDirection = "column" | "row";

/** What a row on request stands for (`rowKeys`): a key the program gives
 *  each of its items. Rows given only a count are keyed by their index. */
export type RepeaterKey = string | number;

/** A row a Repeater asks its program to fill (`onRowNeeded`), or gives
 *  back (`onRowReleased`). */
export interface RepeaterRowRequest {
  /** Where the row is in the list. */
  readonly index: number;
  /** The key of the item the row stands for (its index when the list has
   *  only a count). */
  readonly key: RepeaterKey;
  /** The row: an empty box the program puts the row's content in (`child`). */
  readonly row: RepeaterRow;
}

/** Each key's place; throws on a key given twice. */
function keyPlaces(keys: readonly RepeaterKey[] | null): Map<RepeaterKey, number> {
  const places = new Map<RepeaterKey, number>();
  keys?.forEach((key, at) => {
    if (places.has(key))
      throw new Error(`Repeater.rowKeys: the key ${JSON.stringify(key)} is given twice`);
    places.set(key, at);
  });
  return places;
}

interface RepeaterFrame {
  frame: Box;
  row: WidgetNode;
  /** Its place now: a keyed row moves when its key does. */
  index: number;
  /** What it stands for: its key on request, else its index. */
  readonly key: RepeaterKey;
}

/**
 * A list of rows the program builds itself: one child per item, laid out
 * top to bottom (or left to right), with an empty note while there are
 * none. `each` keeps one row per item of a Signal; `rowsSelectable` adds the
 * desktop's list selection — a click picks a row, the list is one Tab
 * stop, Up/Down/Home/End/PageUp/PageDown move the pick and Enter (or a
 * double-click) activates it. The pick is reported by index; the list
 * never changes an item.
 *
 * @example
 * ```wren
 * import "gui/lists" for Repeater
 * import "gui/toolkit" for Text
 * import "std/signal" for Signal
 * var names = Signal.new(["Ada", "Grace"])
 * var list = Repeater.new().gap(4).each(names) {|n| Text.new(n) }
 * list.rowsSelectable = true
 * list.onSelectionChange {|e| System.print(e.selectedIndex) }
 * list.selectedIndex = 1
 * System.print(list.selectedIndex) //> 1
 * ```
 *
 * @example
 * ```ts
 * import { Text, Repeater } from "../../sdk/gui/toolkit.ts";
 * import { each } from "../../sdk/gui/each.ts";
 * import { signal } from "../../sdk/std/signal.ts";
 * const names = signal(["Ada", "Grace"]);
 * const list = each(names, (n) => new Text(n), new Repeater().gap(4));
 * list.rowsSelectable(true).onSelectionChange((index) => console.log(index));
 * ```
 *
 * @wren-control icon=repeat size=240x160 min=30x24 rows=gap:Spacing,padding omit=font,foreground,tooltip,Click,DoubleClick,KeyDown,KeyUp,Focus,Blur event=SelectionChange
 * @wren-category Lists
 * @wren-container
 */
export class Repeater extends Widget {
  #virtual = false;
  #allRows: WidgetNode[] = [];
  #lazyItems: readonly unknown[] | null = null;
  #makeRow: ((item: unknown, index: number) => WidgetNode) | null = null;
  /** Rows on request (`rowCount`): a released row is handed back to the
   *  program, which disposes it; those it has not yet go with the list. */
  #onRequest = false;
  readonly #rowNeeded: ((request: RepeaterRowRequest) => void)[] = [];
  readonly #rowReleased: ((request: RepeaterRowRequest) => void)[] = [];
  readonly #handedBack = new Set<WidgetNode>();
  readonly #lazyCount = signal(0);
  /** The keys of the rows on request (`rowKeys`), with each one's place;
   *  null when the rows have only a count, whose keys are their indexes. */
  #keys: readonly RepeaterKey[] | null = null;
  #keyIndex = new Map<RepeaterKey, number>();
  /** The pick of a data-backed or on-request list, by key (by index for
   *  rows with only a count), so it follows its item through `rowKeys`. */
  readonly #selectedLazyKey = signal<RepeaterKey | null>(null);
  #spacer: Box | null = null;
  #frames: RepeaterFrame[] = [];
  #visibleRows: WidgetNode[] = [];
  #windowEnd = 0;
  #scrollTop = 0;
  #viewportHeight = 0;
  #scrollLeft = 0;
  #viewportWidth = 0;
  #rowEstimate = 24;
  /** Measured row sizes by row key (by index outside keyed rows), so a
   *  moved row keeps its size; the Fenwick tree below is by place. */
  #measured = new Map<RepeaterKey, number>();
  #heightDeltas = new Float64Array(1025);
  #spacerSizePending = false;
  readonly #direction = signal<RepeaterDirection>("column");
  readonly #selectable = signal(false);
  /** The picked row by identity, so a reorder of the rows keeps the pick on
   *  the same row and a removed row drops it. */
  readonly #selectedRow = signal<WidgetNode | null>(null);
  /** The rows, as a signal (the children less the empty note). */
  readonly #rows = signal<readonly WidgetNode[]>([]);
  readonly #change: ((selectedIndex: number | null) => void)[] = [];
  /** Set while replaceChildren runs: the kernel inserts and removes through
   *  the overrides below, and a sync per step would run the selection
   *  effect — and queue a new row's `selected` — before the child-list
   *  patch the whole replacement queues at its end, which a renderer cannot
   *  apply (the row is not mounted yet). One sync follows the replacement. */
  #replacing = false;
  readonly #activate: ((index: number) => void)[] = [];
  /** The key of the row the last primary press went down on (null: none):
   *  what a double-click activates, wherever that row has moved since. */
  #pressedKey: RepeaterKey | null = null;
  /** "No items" while it has no rows. */
  readonly #emptyNote = new EmptyNote(
    () => {
      // Both read every time: which one counts changes with the mode, and a
      // check that read only one would not follow the other.
      const lazy = this.#lazyCount.get();
      const rows = this.#rows.get().length;
      return (this.#lazyItems ? lazy : rows) === 0;
    },
    (note) => {
      this.relative();
      super.append(note);
    },
  );

  /** Makes an empty list. */
  constructor() {
    super("box");
    // It scrolls its own rows (a long list draws only those near the view,
    // as it scrolls), so in a column it takes the room it is given.
    this.flexCol().scrollY();
    this.onPointerEvent((event) => {
      if (!this.#selectable.get() || event.phase !== "down" || !event.primary || event.button !== 0)
        return;
      const index = this.#rowOf(event.id);
      this.#pressedKey = index < 0 ? null : this.#keyAt(index);
      flagLog("yore.repeater.pressDebug", "repeater", "down", event.id, "row", index);
      if (index < 0) return;
      this.focus();
      this.#pick(index);
    });
    // The list's own press handler makes the LIST the press target, so a
    // press names the list, not a row: the row is the one the pointer went
    // down on (the pointer event names the widget under it).
    this.onPressEvent((event) => {
      if (!this.#selectable.get() || event.clickCount <= 1) return;
      const own = this.#rowOf(event.id);
      const pressed = this.#pressedKey === null ? -1 : this.#indexOfKey(this.#pressedKey);
      const index = own >= 0 ? own : pressed;
      flagLog(
        "yore.repeater.pressDebug",
        "repeater",
        "press",
        event.id,
        "clicks",
        event.clickCount,
        "row",
        index,
      );
      if (index >= 0 && index < this.#rowCount()) this.#fireActivate(index);
    });
    this.onScrollEvent((event) => {
      if (!this.#virtual || event.id !== this.id) return;
      this.#scrollTop = Math.max(0, event.top);
      this.#scrollLeft = Math.max(0, event.left);
      this.#renderWindow();
    });
    this.onResize((event) => {
      if (!this.#virtual || event.id !== this.id) return;
      this.#viewportHeight = event.height;
      this.#viewportWidth = event.width;
      this.#renderWindow();
    });
    this.onKeyEvent((event) => {
      if (!this.#selectable.get() || event.kind !== "down" || event.composing) return;
      const rows = this.#rows.get();
      const current = this.getSelectedIndex() ?? -1;
      if (event.key === "Enter" && !event.modifiers.shift && !event.modifiers.ctrl) {
        if (current < 0) return;
        this.#fireActivate(current);
        return { type: "consume" };
      }
      const key = this.#navigationKey(event);
      if (!key) return;
      const page =
        key === "PageUp" || key === "PageDown"
          ? listPageSize(
              listViewportHeight(this),
              this.#virtual ? this.#rowEstimate : (rows[0]?.measure().height ?? 0),
            )
          : 1;
      const next = listNavigationIndex(key, current, this.#rowCount(), page);
      if (next < 0) return { type: "consume" };
      this.#pick(next);
      if (this.#virtual) this.#revealVirtual(next);
      else rows[next]?.scrollIntoView();
      return { type: "consume" };
    });
    // The selected wash follows the pick: the picked row is marked selected,
    // every other row unmarked (only while selectable, so a plain list of
    // rows keeps exactly the tree and states it had).
    this.own(
      effect(() => {
        if (!this.#selectable.get()) return;
        const picked = this.#selectedRow.get();
        const lazyPicked = this.#selectedLazyKey.get();
        for (const row of this.#virtual ? this.#visibleRows : this.#rows.get())
          if (row instanceof Widget)
            row.selected(
              this.#lazyItems
                ? this.#frames.some((frame) => frame.row === row && frame.key === lazyPicked)
                : row === picked,
            );
      }),
    );
    this.own(() => {
      this.#releaseFrames();
      for (const row of this.#handedBack) if (row.lifecycle !== "disposed") row.dispose();
      this.#handedBack.clear();
      for (const row of this.#allRows) if (row.lifecycle !== "disposed") row.dispose();
    });
    this.afterMount(() => this.#sizeSpacer());
  }

  #releaseFrames(): void {
    for (const { frame, row, index, key } of this.#frames) {
      if (frame.lifecycle !== "disposed") {
        frame.remove(row);
        frame.dispose();
      }
      this.#releaseRow(row, index, key);
    }
    this.#frames = [];
    this.#visibleRows = [];
  }

  /** A data row leaving the window is disposed; a row on request goes back
   *  to the program (`onRowReleased`), which disposes it. */
  #releaseRow(row: WidgetNode, index: number, key: RepeaterKey): void {
    if (!this.#lazyItems || row.lifecycle === "disposed") return;
    if (!this.#onRequest) {
      row.dispose();
      return;
    }
    if (!this.#handedBack.has(row)) {
      this.#handedBack.add(row);
      row.own(() => this.#handedBack.delete(row));
    }
    // A row whose key is still in the list (it left the view, not the
    // list) is reported where its key is now: it may have moved since it
    // was shown.
    const now = this.#keys ? this.#indexOfKey(key) : -1;
    const request = { index: now >= 0 ? now : index, key, row: row as RepeaterRow };
    for (const fn of this.#rowReleased) fn(request);
  }

  #rowCount(): number {
    return (
      this.#lazyItems?.length ?? (this.#virtual ? this.#allRows.length : this.#rows.get().length)
    );
  }

  /** The key of the row at a place: its own on request, else its index. */
  #keyAt(index: number): RepeaterKey {
    return this.#keys ? this.#keys[index]! : index;
  }

  /** Where the row with that key is now, or -1 when no row has it. */
  #indexOfKey(key: RepeaterKey): number {
    if (this.#keys) return this.#keyIndex.get(key) ?? -1;
    return typeof key === "number" && Number.isInteger(key) && key >= 0 && key < this.#rowCount()
      ? key
      : -1;
  }

  #startVirtual(rows: readonly WidgetNode[]): void {
    const previousSpacer = this.#spacer;
    this.#virtual = true;
    this.#allRows = [...rows];
    this.#resetMeasurements();
    const note = this.#emptyNote.children[0];
    for (const row of rows) if (row.parent === this) super.remove(row);
    // It keeps the whole list's size: as a flex item it would shrink to the
    // view, and the list would have nothing to scroll.
    this.#spacer = new Box().relative().minW(0).flexNone();
    this.#sizeSpacer();
    this.#replacing = true;
    try {
      super.replaceChildren(note ? [this.#spacer, note] : [this.#spacer]);
    } finally {
      this.#replacing = false;
    }
    previousSpacer?.dispose();
    this.#rows.set(this.#allRows);
    this.#renderWindow();
  }

  #renderWindow(): void {
    const spacer = this.#spacer;
    if (!spacer) return;
    const horizontal = this.#direction.get() === "row";
    const position = horizontal ? this.#scrollLeft : this.#scrollTop;
    const viewport = horizontal ? this.#viewportWidth : this.#viewportHeight;
    const first = this.#indexAt(position);
    const last = this.#indexAt(position + (viewport || 12 * this.#rowEstimate));
    const start = Math.max(0, first - 4);
    const end = Math.min(this.#rowCount(), last + 5);
    this.#windowEnd = end;
    // A frame is kept by what it stands for: a row on request by its key,
    // wherever that key is now (it moves with it), a held row by its place.
    const retained = new Map<RepeaterKey, RepeaterFrame>();
    for (const entry of this.#frames) {
      const { frame, row, key } = entry;
      const index = this.#lazyItems !== null ? this.#indexOfKey(key) : entry.index;
      if (
        frame.lifecycle !== "disposed" &&
        index >= start &&
        index < end &&
        (this.#lazyItems !== null || row === this.#allRows[index])
      ) {
        entry.index = index;
        retained.set(key, entry);
        continue;
      }
      if (frame.lifecycle !== "disposed") {
        frame.remove(row);
        frame.dispose();
      }
      this.#releaseRow(row, entry.index, key);
    }
    this.#frames = [];
    this.#visibleRows = [];
    for (let index = start; index < end; index++) {
      const key = this.#keyAt(index);
      const existing = retained.get(key);
      if (existing) {
        if (horizontal) existing.frame.left(this.#offset(index));
        else existing.frame.top(this.#offset(index));
        this.#frames.push(existing);
        this.#visibleRows.push(existing.row);
        continue;
      }
      const row = this.#onRequest
        ? this.#requestRow(index, key)
        : this.#lazyItems
          ? this.#makeRow!(this.#lazyItems[index], index)
          : this.#allRows[index]!;
      const frame = horizontal
        ? new Box().absolute().left(this.#offset(index)).top(0)
        : new Box().absolute().left(0).right(0).top(this.#offset(index));
      frame.onResize((event) => {
        const size = horizontal ? event.width : event.height;
        if (event.id !== frame.id || size <= 0) return;
        this.#measureRow(key, size);
      });
      frame.child(row);
      spacer.child(frame);
      this.#frames.push({ frame, row, index, key });
      this.#visibleRows.push(row);
      if (this.#selectable.get() && row instanceof Widget)
        row.selected(
          this.#lazyItems ? key === this.#selectedLazyKey.get() : row === this.#selectedRow.get(),
        );
    }
  }

  #revealVirtual(index: number): void {
    const top = this.#offset(index);
    const bottom = this.#offset(index + 1) - this.#rowGap();
    const horizontal = this.#direction.get() === "row";
    const position = horizontal ? this.#scrollLeft : this.#scrollTop;
    const viewport = horizontal ? this.#viewportWidth : this.#viewportHeight;
    const next =
      top < position
        ? top
        : bottom > position + viewport
          ? Math.max(0, bottom - viewport)
          : position;
    if (horizontal) this.#scrollLeft = next;
    else this.#scrollTop = next;
    this.#renderWindow();
    if (this.lifecycle === "mounted") this.scrollTo(this.#scrollLeft, this.#scrollTop);
  }

  #sizeSpacer(): void {
    const total = Math.max(
      0,
      this.#offset(this.#rowCount()) - (this.#rowCount() ? this.#rowGap() : 0),
    );
    if (this.#direction.get() === "row") this.#spacer?.w(total).h("100%");
    else this.#spacer?.h(total).w("100%");
  }

  #scheduleSpacerSize(): void {
    if (this.#spacerSizePending) return;
    this.#spacerSizePending = true;
    queueMicrotask(() => {
      this.#spacerSizePending = false;
      if (this.lifecycle !== "disposed") this.#sizeSpacer();
    });
  }

  #offset(index: number): number {
    let delta = 0;
    for (let at = index; at > 0; at -= at & -at) delta += this.#heightDeltas[at] ?? 0;
    return index * (this.#rowEstimate + this.#rowGap()) + delta;
  }

  #rowGap(): number {
    const layout = this.state.layout;
    return this.#direction.get() === "row"
      ? (layout.columnGap ?? layout.gap ?? 0)
      : (layout.rowGap ?? layout.gap ?? 0);
  }

  #resetMeasurements(): void {
    this.#measured.clear();
    let capacity = 1024;
    while (capacity < this.#rowCount()) capacity *= 2;
    this.#heightDeltas = new Float64Array(capacity + 1);
  }

  #ensureMeasureCapacity(): void {
    if (this.#rowCount() < this.#heightDeltas.length) return;
    this.#rebuildMeasurements();
  }

  /** Builds the by-place tree again from the sizes kept by key (the rows
   *  moved, or there are more of them); a size whose row left is dropped. */
  #rebuildMeasurements(): void {
    const prior = new Map(this.#measured);
    this.#resetMeasurements();
    for (const [key, size] of prior) {
      const index = this.#indexOfKey(key);
      if (index >= 0) this.#storeMeasurement(key, index, size);
    }
  }

  #storeMeasurement(key: RepeaterKey, index: number, size: number): void {
    const old = this.#measured.get(key) ?? this.#rowEstimate;
    const delta = size - old;
    if (delta === 0) return;
    if (size === this.#rowEstimate) this.#measured.delete(key);
    else this.#measured.set(key, size);
    for (let at = index + 1; at < this.#heightDeltas.length; at += at & -at) {
      const current = this.#heightDeltas[at];
      if (current === undefined) throw new RangeError("Repeater height index is out of range");
      this.#heightDeltas[at] = current + delta;
    }
  }

  #indexAt(offset: number): number {
    let low = 0;
    let high = this.#rowCount();
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.#offset(mid + 1) - this.#rowGap() <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  #measureRow(key: RepeaterKey, height: number): void {
    if (this.#measured.get(key) === height) return;
    if (height === this.#rowEstimate && !this.#measured.has(key)) return;
    const index = this.#indexOfKey(key);
    if (index < 0) return;
    this.#storeMeasurement(key, index, height);
    this.#sizeSpacer();
    this.#renderWindow();
  }

  /** The row an event's target widget is in (the row itself, or anything
   *  inside it); -1 for none (the list's own padding). */
  #rowOf(target: number): number {
    const within = (node: WidgetNode): boolean =>
      node.id === target || node.childNodes.some(within);
    if (this.#virtual) return this.#frames.find(({ row }) => within(row))?.index ?? -1;
    return this.#rows.get().findIndex(within);
  }

  /** A navigation key, with Left/Right standing for Up/Down in a row of rows. */
  #navigationKey(event: {
    readonly key: string;
    readonly modifiers: { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };
  }): ListNavigationKey | null {
    if (this.#direction.get() === "row") {
      if (event.key === "ArrowLeft") return listNavigationKey({ ...event, key: "ArrowUp" });
      if (event.key === "ArrowRight") return listNavigationKey({ ...event, key: "ArrowDown" });
      if (event.key === "ArrowUp" || event.key === "ArrowDown") return null;
    }
    return listNavigationKey(event);
  }

  #pick(index: number): void {
    if (this.#lazyItems) {
      const key = this.#keyAt(index);
      if (key === this.#selectedLazyKey.get()) return;
      this.#selectedLazyKey.set(key);
      this.#fireChange();
      return;
    }
    const row = this.#rows.get()[index] ?? null;
    this.#selectedLazyKey.set(null);
    if (row === this.#selectedRow.get()) return;
    this.#selectedRow.set(row);
    this.#fireChange();
  }

  #fireChange(): void {
    untrack(() => {
      const index = this.getSelectedIndex();
      for (const fn of this.#change) fn(index);
    });
  }

  #fireActivate(index: number): void {
    for (const fn of this.#activate) fn(index);
  }

  /** Reads the children back into the rows signal; a picked row that left
   *  drops the pick (reported, like a user's). */
  #syncRows(): void {
    const note = this.#emptyNote.children[0];
    const rows = this.childNodes.filter((child) => child !== note);
    const same =
      rows.length === this.#rows.get().length &&
      rows.every((row, i) => row === this.#rows.get()[i]);
    if (!same) this.#rows.set(rows);
    const picked = this.#selectedRow.get();
    if (picked && !rows.includes(picked)) {
      this.#selectedRow.set(null);
      this.#fireChange();
    }
  }

  /** Replaces the rows with data and an on-request row builder. The builder
   * runs only for the visible window; rows are disposed on exit. The eager
   * child API remains available separately for callers that own row widgets. */
  data<T>(items: readonly T[], makeRow: (item: T, index: number) => WidgetNode): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      const started = performance.now();
      this.#releaseFrames();
      for (const row of this.#allRows) if (row.lifecycle !== "disposed") row.dispose();
      this.#lazyItems = null;
      this.#onRequest = false;
      this.#setKeys(null);
      this.#startVirtual([]);
      this.#lazyItems = items;
      this.#makeRow = makeRow as (item: unknown, index: number) => WidgetNode;
      this.#selectedRow.set(null);
      this.#selectedLazyKey.set(null);
      this.#lazyCount.set(items.length);
      this.#resetMeasurements();
      this.#sizeSpacer();
      this.#renderWindow();
      flagLog(
        "yore.collections.itemDebug",
        "collections-items",
        "Repeater.data",
        items.length,
        "items",
        Math.round(performance.now() - started),
        "ms",
        this.#frames.length,
        "realized",
      );
      return this;
    });
  }

  /**
   * Builds its rows as they come into view: the list has `count` rows, and
   * for each one it shows it hands the program an empty row to fill
   * (`onRowNeeded`), which it gives back when the row leaves the view
   * (`onRowReleased`). A long list costs only the rows on screen. A new
   * count keeps the rows already shown below it; the program refills a row
   * whose item changed. Picking, the keys and the empty note work as for
   * any rows.
   *
   * @example
   * ```wren
   * import "gui/lists" for Repeater
   * import "gui/toolkit" for Text
   * var list = Repeater.new()
   * list.onRowNeeded {|e| e.row.child(Text.new("Row %(e.index)")) }
   * list.onRowReleased {|e| e.row.dispose() }
   * list.rowCount = 5000
   * System.print(list.rowCount) //> 5000
   * ```
   */
  rowCount(count: number): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      this.#setRowsOnRequest(null, Math.max(0, Math.floor(count)));
      return this;
    });
  }

  /**
   * Builds its rows as they come into view, one for each key (`rowCount`
   * with a key per row): the program keys its items, and a row stands for
   * its key, not its place. When the keys change, a row whose key is still
   * there moves with it and is not asked for again; a row whose key left
   * goes back to the program (`onRowReleased`). The pick follows its key,
   * and clears when the key leaves. Each key appears once.
   *
   * @example
   * ```wren
   * import "gui/lists" for Repeater
   * import "gui/toolkit" for Text
   * var list = Repeater.new()
   * list.onRowNeeded {|e| e.row.child(Text.new("Item %(e.key)")) }
   * list.onRowReleased {|e| e.row.dispose() }
   * list.rowKeys = ["ada", "grace"]
   * list.rowKeys = ["alan", "ada", "grace"]
   * System.print(list.rowCount) //> 3
   * ```
   */
  rowKeys(keys: readonly RepeaterKey[]): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      this.#setRowsOnRequest([...keys], keys.length);
      return this;
    });
  }

  /** The key of each row, in order (a list with only a count: its indexes). */
  getRowKeys(): readonly RepeaterKey[] {
    if (this.#keys) return [...this.#keys];
    return Array.from({ length: this.#rowCount() }, (_, index) => index);
  }

  /** Gives the rows on request their keys (null: keyed by index) and count. */
  #setRowsOnRequest(keys: RepeaterKey[] | null, count: number): void {
    // Checked before anything changes: a key given twice is the caller's bug.
    const index = keyPlaces(keys);
    const picked = this.#selectedLazyKey.get();
    // A pick waiting for its key leaves without a report: it was no row.
    const pickedShown =
      picked !== null && this.#lazyItems !== null && this.#indexOfKey(picked) >= 0;
    if (!this.#onRequest) {
      this.#releaseFrames();
      for (const row of this.#allRows) if (row.lifecycle !== "disposed") row.dispose();
      this.#lazyItems = null;
      this.#setKeys(null);
      this.#startVirtual([]);
      this.#onRequest = true;
      this.#makeRow = null;
      this.#selectedRow.set(null);
    }
    const wasKeyed = this.#keys !== null;
    this.#keys = keys;
    this.#keyIndex = index;
    this.#lazyItems = { length: count } as readonly unknown[];
    if (picked !== null && this.#indexOfKey(picked) < 0) {
      this.#selectedLazyKey.set(null);
      if (pickedShown) this.#fireChange();
    }
    this.#lazyCount.set(count);
    // Keyed rows move: their sizes go to their new places.
    if (keys || wasKeyed) this.#rebuildMeasurements();
    else this.#ensureMeasureCapacity();
    this.#sizeSpacer();
    this.#renderWindow();
  }

  /** Sets (or clears) the keys of the rows on request. */
  #setKeys(keys: readonly RepeaterKey[] | null): void {
    this.#keyIndex = keyPlaces(keys);
    this.#keys = keys;
  }

  /** How many rows it has (built or not). */
  getRowCount(): number {
    return this.#rowCount();
  }

  /**
   * A row is coming into view (`rowCount`): put its content in `e.row`.
   *
   * @wren-template
   */
  onRowNeeded(handler: (request: RepeaterRowRequest) => void): this {
    this.#rowNeeded.push(handler);
    return this;
  }

  /**
   * A row left the view (or the list): `e.row` is the program's again, to
   * dispose with whatever it built for it.
   */
  onRowReleased(handler: (request: RepeaterRowRequest) => void): this {
    this.#rowReleased.push(handler);
    return this;
  }

  /**
   * The size of a row not yet shown, in pixels (a column's row height, a
   * row's row width): rows shown are measured. 24 by default.
   */
  estimatedRowSize(size: number): this {
    return untrack(() => {
      this.#rowEstimate = Math.max(1, size);
      this.#resetMeasurements();
      this.#sizeSpacer();
      if (this.#virtual) this.#renderWindow();
      return this;
    });
  }

  /** The size of a row not yet shown. */
  getEstimatedRowSize(): number {
    return this.#rowEstimate;
  }

  #requestRow(index: number, key: RepeaterKey): RepeaterRow {
    const row = makeRepeaterRow();
    dressRepeaterRow(row, this.#selectable.get());
    const request = { index, key, row };
    for (const fn of this.#rowNeeded) fn(request);
    return row;
  }

  override replaceChildren(children: readonly WidgetNode[]): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      if (this.#lazyItems) {
        this.#releaseFrames();
        this.#lazyItems = null;
        this.#onRequest = false;
        this.#setKeys(null);
        this.#makeRow = null;
        this.#lazyCount.set(0);
        this.#selectedLazyKey.set(null);
      }
      if (this.#virtual || children.length > 100) {
        this.#releaseFrames();
        const keep = new Set(children);
        for (const row of this.#allRows) if (!keep.has(row)) row.dispose();
        this.#startVirtual(children);
        return this;
      }
      const note = this.#emptyNote.children[0];
      const rows = note ? children.filter((child) => child !== note) : children;
      this.#replacing = true;
      try {
        super.replaceChildren(note ? [...rows, note] : rows);
      } finally {
        this.#replacing = false;
      }
      this.#syncRows();
      return this;
    });
  }

  override append(child: WidgetNode): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      if (this.#lazyItems && !this.#replacing)
        throw new Error("use data() to update a data-backed Repeater");
      if (this.#virtual && !this.#replacing) {
        this.#allRows.push(child);
        this.#ensureMeasureCapacity();
        this.#scheduleSpacerSize();
        if (this.#allRows.length <= this.#windowEnd + 1) this.#renderWindow();
        return this;
      }
      if (this.#rows.get().length >= 100) {
        this.#startVirtual([...this.#rows.get(), child]);
        return this;
      }
      const note = this.#emptyNote.children[0];
      if (note && child !== note) super.insert(child, this.childNodes.indexOf(note));
      else super.append(child);
      if (!this.#replacing) this.#syncRows();
      return this;
    });
  }

  override insert(child: WidgetNode, index: number): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      if (this.#lazyItems && !this.#replacing)
        throw new Error("use data() to update a data-backed Repeater");
      if (this.#virtual && !this.#replacing) {
        this.#allRows.splice(index, 0, child);
        this.#resetMeasurements();
        this.#scheduleSpacerSize();
        this.#renderWindow();
        return this;
      }
      const note = this.#emptyNote.children[0];
      const at = note ? Math.min(index, this.childNodes.indexOf(note)) : index;
      super.insert(child, at);
      if (!this.#replacing) this.#syncRows();
      return this;
    });
  }

  override remove(child: WidgetNode): boolean {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      if (this.#lazyItems && !this.#replacing)
        throw new Error("use data() to update a data-backed Repeater");
      if (this.#virtual && !this.#replacing) {
        const index = this.#allRows.indexOf(child);
        if (index < 0) return false;
        this.#releaseFrames();
        this.#allRows.splice(index, 1);
        this.#rows.set([...this.#allRows]);
        this.#allRows = [...this.#rows.get()];
        this.#resetMeasurements();
        this.#scheduleSpacerSize();
        this.#renderWindow();
        return true;
      }
      const removed = super.remove(child);
      if (removed && !this.#replacing) this.#syncRows();
      return removed;
    });
  }

  /**
   * Which way the rows stack: top to bottom ("column") or left to right ("row").
   *
   * @wren-design options=column,row
   */
  direction(value: RepeaterDirection): this {
    const changed = value !== this.#direction.get();
    this.#direction.set(value);
    if (changed && this.#virtual) {
      this.#releaseFrames();
      this.#resetMeasurements();
      this.#sizeSpacer();
      this.#renderWindow();
    }
    return value === "row" ? this.flexRow().items("stretch").scrollX() : this.flexCol().scrollY();
  }

  /** Which way the rows stack. */
  getDirection(): RepeaterDirection {
    return this.#direction.get();
  }

  /** Follows a signal with the direction. */
  bindDirection(value: ReadSignal<RepeaterDirection>): this {
    return this.own(effect(() => this.direction(value.get())));
  }

  /**
   * Sets the note shown while there are no rows.
   *
   * @wren-design label=Empty_Text
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while there are no rows. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal with the note shown while there are no rows. */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /**
   * Whether the user may pick a row: a click picks it, the list becomes one
   * Tab stop, the arrow keys move the pick and Enter activates it.
   *
   * @wren-design label=Selectable
   */
  rowsSelectable(value = true): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      this.#selectable.set(value);
      this.control({ focusStop: value });
      this.semantics({ role: value ? "listbox" : "list", focusable: value });
      if (this.#onRequest)
        for (const { row } of this.#frames)
          if (row instanceof RepeaterRow) dressRepeaterRow(row, value);
      if (value) this.paintState("focus", new Style().focusRing());
      else {
        this.paintState("focus", new Style());
        for (const row of this.#rows.get()) if (row instanceof Widget) row.selected(false);
      }
      return this;
    });
  }

  /** Whether the user may pick a row. */
  isRowsSelectable(): boolean {
    return this.#selectable.get();
  }

  /** Follows a signal with whether the user may pick a row. */
  bindRowsSelectable(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.rowsSelectable(value.get())));
  }

  /**
   * Picks the row at that index (null: none). The pick stays on the row
   * when the rows reorder, and clears when the row leaves. With keyed rows
   * (`rowKeys`) the pick is the key at that index and follows it; with only
   * a count (`rowCount`) the pick is a place: it clears only past a new
   * count, and a program whose items move sets it again.
   */
  selectedIndex(index: number | null): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      if (this.#lazyItems) {
        this.#selectedLazyKey.set(
          index !== null && index >= 0 && index < this.#rowCount() ? this.#keyAt(index) : null,
        );
        return this;
      }
      const row = index === null ? null : (this.#rows.get()[index] ?? null);
      this.#selectedRow.set(row);
      this.#selectedLazyKey.set(null);
      return this;
    });
  }

  /** Its rows, in order: every one it holds, whether or not it is drawn
   *  now (a long list draws only the rows near the view). Rows on request
   *  (`rowCount`) are only the ones built now, near the view. */
  getRows(): readonly WidgetNode[] {
    if (this.#onRequest) return [...this.#visibleRows];
    return this.#virtual ? [...this.#allRows] : this.#rows.get();
  }

  /** The index of the picked row, or null. */
  getSelectedIndex(): number | null {
    if (this.#lazyItems) {
      const key = this.#selectedLazyKey.get();
      if (key === null) return null;
      const index = this.#indexOfKey(key);
      return index < 0 ? null : index;
    }
    const row = this.#selectedRow.get();
    if (!row) return null;
    const index = this.#rows.get().indexOf(row);
    return index < 0 ? null : index;
  }

  /**
   * Picks the row with that key (`rowKeys`; null: none). The pick stays on
   * the key when the rows move, and clears when the key leaves. A key no
   * row has yet waits for it: the index is null until a row with that key
   * arrives, and a change of keys without it clears it silently. A list
   * with only a count, or rows of its own, keys each row by its index.
   */
  selectedKey(key: RepeaterKey | null): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      // Rows of its own are keyed by index, and their pick is the row.
      if (!this.#lazyItems && this.#rowCount() > 0)
        return this.selectedIndex(typeof key === "number" ? key : null);
      // Kept even while no row has it: the pick waits for its key (a pick
      // made before the rows arrive).
      this.#selectedLazyKey.set(key);
      return this;
    });
  }

  /** The key of the picked row (or of a pick waiting for its row), or null. */
  getSelectedKey(): RepeaterKey | null {
    if (this.#lazyItems || this.#rowCount() === 0) return this.#selectedLazyKey.get();
    return this.getSelectedIndex();
  }

  /** Follows a signal with the picked row's index. */
  bindSelectedIndex(value: ReadSignal<number | null>): this {
    return this.own(effect(() => this.selectedIndex(value.get())));
  }

  /**
   * The user picked a row (a click, or a navigation key), or the picked row
   * left: its index, or null.
   *
   * @wren-design
   */
  onSelectionChange(handler: (selectedIndex: number | null) => void): this {
    this.#change.push(handler);
    return this;
  }

  /**
   * The user activated a row: Enter on the picked row, or a double-click.
   *
   * @wren-design
   */
  onItemActivate(handler: (index: number) => void): this {
    this.#activate.push(handler);
    return this;
  }
}
