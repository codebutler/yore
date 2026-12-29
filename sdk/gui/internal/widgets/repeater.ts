// Retained Repeater widget (F16.5): a flow container of rows with the
// single-select list contract (one Tab stop, roving selection, Enter
// activates) over ARBITRARY row widgets. It knows only rows: what a row is
// made of, and which item it stands for, is its caller's (a program's
// `items(source) {|item| … }` block, or a Wrench row template).

import { Style } from "../style.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
  type ListNavigationKey,
} from "../list-navigation.ts";
import { ListTypeAhead } from "../list-typeahead.ts";
import { effect, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";
import { EmptyNote } from "./empty-note.ts";
import { Widget, type DesignRows } from "./widget.ts";
import { RepeaterRow, dressRepeaterRow, makeRepeaterRow } from "./repeater-row.ts";
import { requiredValue } from "../invariant.ts";
import { Listeners } from "../listeners.ts";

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

/** Row behavior supplied by a list after its own row state is initialized. */
interface RepeaterRowBehavior {
  makeRow(index: number, key: RepeaterKey): RepeaterRow;
  label(index: number, key: RepeaterKey): string | undefined;
  inFlow(count: number): boolean;
  pickOnPress(): boolean;
  released(request: RepeaterRowRequest, taken: boolean): void;
}

/** A key a list may move its pick by (`moveByKey`): its value and the
 *  modifiers held. */
export interface RepeaterKeySample {
  /** The key's value ("ArrowDown", "PageUp", "g"). */
  readonly key: string;
  /** Whether Shift was held. */
  readonly shift: boolean;
  /** Whether Alt (Option) was held. */
  readonly alt: boolean;
  /** Whether Control was held. */
  readonly ctrl: boolean;
  /** Whether Meta (Command) was held. */
  readonly meta: boolean;
}

/** Hears each press that completes on a row that may be picked, by the row's
 *  index, after its pick: the row already picked counts too, where
 *  `onSelectionChange` has nothing to tell. For lists whose press does
 *  something (an open Select, a palette). */
export let onRowPress: (list: Repeater, pressed: (index: number) => void) => void;

/** How a long list is windowed (`virtual`). */
export interface ListVirtualOptions {
  /** A row's height, for the rows not yet shown. */
  readonly estimateSize: number;
  /** Rows kept ready above and below the viewport. */
  readonly overscan?: number;
  /** Measure each row's real height (rows of varying height). */
  readonly measureRows?: boolean;
}

/** The rows that exist now: from `start` up to (not including) `end`. */
export interface IndexRange {
  /** The first row's index. */
  readonly start: number;
  /** One past the last row's index. */
  readonly end: number;
}

/** Each key's place; throws on a key given twice. */
export function keyPlaces(
  keys: readonly RepeaterKey[] | null,
  owner = "Repeater",
): Map<RepeaterKey, number> {
  const places = new Map<RepeaterKey, number>();
  keys?.forEach((key, at) => {
    if (places.has(key))
      throw new Error(`${owner}.rowKeys: the key ${JSON.stringify(key)} is given twice`);
    places.set(key, at);
  });
  return places;
}

/** Refuses a place `count` rows do not have (past them, negative, not a
 *  whole number, or any place while there are none); null always passes. */
export function checkRowPlace(index: number | null, count: number, owner = "Repeater"): void {
  if (index === null) return;
  if (!Number.isInteger(index) || index < 0 || index >= count)
    throw new RangeError(
      `${owner}.selectedIndex: no row at ${String(index)} (the list has ${String(count)} rows).`,
    );
}

/** The text a row shows: its accessible name, else its first text, depth first. */
function rowText(node: WidgetNode): string | null {
  const { semantics, content } = widgetKernel(node).state;
  const own = semantics.label ?? content.text;
  if (typeof own === "string" && own !== "") return own;
  for (const child of node.childNodes) {
    const found = rowText(child);
    if (found !== null) return found;
  }
  return null;
}

interface RepeaterFrame {
  /** The positioned box a windowed row sits in (null: a row in flow). */
  frame: Box | null;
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
  static {
    onRowPress = (list, pressed) => {
      list.#rowPress.add(pressed);
    };
  }

  #rowBehavior: RepeaterRowBehavior | null = null;
  #virtual = false;
  #allRows: WidgetNode[] = [];
  #lazyItems: readonly unknown[] | null = null;
  #makeRow: ((item: unknown, index: number) => WidgetNode) | null = null;
  /** Rows on request (`rowCount`): a released row is handed back to the
   *  program, which disposes it; those it has not yet go with the list. */
  #onRequest = false;
  readonly #rowNeeded = new Listeners<(request: RepeaterRowRequest) => void>();
  readonly #rowReleased = new Listeners<(request: RepeaterRowRequest) => void>();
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
  /** Rows kept ready beyond each edge of the view. */
  #overscan = 4;
  /** Whether rows shown are measured (else each is the estimated size). */
  #measureRows = true;
  /** Rows on request laid out in flow, every one built (a short list a
   *  subclass keeps unwindowed, `inFlowRows`), instead of windowed. */
  #inFlow = false;
  /** Rows on request share the list's length (`rowsFill`): every one is
   *  built, in flow, and each fills an equal part. */
  #rowsFill = false;
  /** The row kept under the top edge while rows above it are measured
   *  (`restoreTop`, a width change), until the reader scrolls. */
  #pinnedIndex: number | null = null;
  #contentSize = -1;
  readonly #sizeHandlers = new Listeners<(size: number) => void>();
  #range: IndexRange = { start: 0, end: 0 };
  #cancelReveal: (() => void) | null = null;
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
  readonly #change = new Listeners<(selectedIndex: number | null) => void>();
  /** Set while replaceChildren runs: the kernel inserts and removes through
   *  the overrides below, and a sync per step would run the selection
   *  effect — and queue a new row's `selected` — before the child-list
   *  patch the whole replacement queues at its end, which a renderer cannot
   *  apply (the row is not mounted yet). One sync follows the replacement. */
  #replacing = false;
  readonly #activate = new Listeners<(index: number) => void>();
  readonly #rowPress = new Listeners<(index: number) => void>();
  /** The key of the row the last primary press went down on (null: none):
   *  what a double-click activates, wherever that row has moved since. */
  #pressedKey: RepeaterKey | null = null;
  /** Typed characters find the next row whose text starts with them. */
  readonly #typeAhead = new ListTypeAhead();
  /** "No items" while it has no rows. */
  readonly #emptyNote: EmptyNote;

  /** Makes an empty list. */
  constructor() {
    super("box");
    this.#emptyNote = new EmptyNote(
      () => {
        // Both read every time: which one counts changes with the mode, and a
        // check that read only one would not follow the other.
        const lazy = this.#lazyCount.get();
        const rows = this.#rows.get().length;
        return (this.#lazyItems ? lazy : rows) === 0;
      },
      (note) => {
        this.relative();
        // The note is no row: it goes in whatever the rows are.
        this.#replacing = true;
        try {
          super.append(note);
        } finally {
          this.#replacing = false;
        }
      },
    );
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
      // A list that picks on release picks when the press comes.
      if (this.pickOnPress()) this.#pick(index);
    });
    // The list's own press handler makes the LIST the press target, so a
    // press names the list, not a row: the row is the one the pointer went
    // down on (the pointer event names the widget under it).
    this.onPressEvent((event) => {
      if (!this.#selectable.get()) return;
      const onRelease = !this.pickOnPress();
      if (event.clickCount <= 1 && !onRelease && this.#rowPress.size === 0) return;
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
      if (index < 0 || index >= this.#rowCount()) return;
      if (onRelease) this.#pick(index);
      for (const heard of this.#rowPress.values()) heard(index);
      if (event.clickCount > 1) this.#fireActivate(index);
    });
    this.onScrollEvent((event) => {
      if (!this.#virtual || event.id !== this.id) return;
      const horizontal = this.#direction.get() === "row";
      if ((horizontal ? event.left : event.top) !== this.#position()) this.#pinnedIndex = null;
      this.#scrollTop = Math.max(0, event.top);
      this.#scrollLeft = Math.max(0, event.left);
      this.#renderWindow();
    });
    this.onResize((event) => {
      if (!this.#virtual || event.id !== this.id) return;
      // Measured rows across a new width wrap again: their sizes go, and
      // the row at the top stays there while they are measured anew.
      const horizontal = this.#direction.get() === "row";
      const across = horizontal ? event.height : event.width;
      const before = horizontal ? this.#viewportHeight : this.#viewportWidth;
      if (this.#measureRows && this.#lazyItems && across !== before && before > 0) {
        const anchor = this.#indexAt(this.#position());
        this.#viewportHeight = event.height;
        this.#viewportWidth = event.width;
        this.#resetMeasurements();
        this.#sizeSpacer();
        if (anchor > 0) {
          this.#pinnedIndex = anchor;
          this.#setPosition(this.#offset(anchor));
          this.#scrollToPosition();
        }
      }
      this.#viewportHeight = Math.max(0, event.height);
      this.#viewportWidth = Math.max(0, event.width);
      this.#clampScroll(this.#pinnedIndex !== null);
      this.#renderWindow();
    });
    this.onKeyEvent((event) => {
      if (!this.#selectable.get() || event.kind !== "down" || event.composing) return;
      const current = this.#selectedIndexNow() ?? -1;
      if (event.key === "Enter" && !event.modifiers.shift && !event.modifiers.ctrl) {
        // Enter is the list's only when someone hears the activation:
        // otherwise it goes on (a dialog's default button).
        if (current < 0 || this.#activate.size === 0) return;
        this.#fireActivate(current);
        return { type: "consume" };
      }
      // Typing finds a row only where it is not text being typed (a field
      // in a row hears its own keys).
      const next = this.#keyTarget({ key: event.key, ...event.modifiers }, !event.inText);
      if (next === null) return;
      if (next < 0) return { type: "consume" };
      this.#pick(next);
      this.#reveal(next);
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
      this.#cancelReveal?.();
      this.#releaseFrames();
      for (const row of this.#handedBack) if (row.lifecycle !== "disposed") row.dispose();
      this.#handedBack.clear();
      for (const row of this.#allRows) if (row.lifecycle !== "disposed") row.dispose();
    });
    this.afterMount(() => {
      this.#sizeSpacer();
    });
  }

  #releaseFrames(): void {
    for (const { frame, row, index, key } of this.#frames) {
      this.#detach(frame, row);
      this.#releaseRow(row, index, key);
    }
    this.#frames = [];
    this.#visibleRows = [];
  }

  /** Takes a row out of the list: out of its frame (which goes), or out of
   *  the list itself when it was in flow. */
  #detach(frame: Box | null, row: WidgetNode): void {
    if (frame) {
      if (frame.lifecycle !== "disposed") {
        frame.remove(row);
        frame.dispose();
      }
      return;
    }
    if (row.parent !== this) return;
    this.#replacing = true;
    try {
      super.remove(row);
    } finally {
      this.#replacing = false;
    }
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
    for (const fn of this.#rowReleased.values()) fn(request);
    this.rowReleased(request, this.#rowReleased.size > 0);
  }

  #rowCount(): number {
    return (
      this.#lazyItems?.length ?? (this.#virtual ? this.#allRows.length : this.#rows.get().length)
    );
  }

  /** The key of the row at a place: its own on request, else its index. */
  #keyAt(index: number): RepeaterKey {
    return this.#keys ? requiredValue(this.#keys[index], "required this.#keys[index]") : index;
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

  /** Draws the rows in view (or, in flow, every row); a row whose key is
   *  in `rebuild` is given back and asked for again. */
  #renderWindow(rebuild?: ReadonlySet<RepeaterKey>): void {
    if (this.#inFlow) {
      this.#renderInFlow(rebuild);
      return;
    }
    const spacer = this.#spacer;
    if (!spacer) return;
    const horizontal = this.#direction.get() === "row";
    const position = this.#position();
    const viewport = horizontal ? this.#viewportWidth : this.#viewportHeight;
    const first = this.#indexAt(position);
    const last = this.#indexAt(position + (viewport || 12 * this.#rowEstimate));
    const start = Math.max(0, first - this.#overscan);
    const end = Math.min(this.#rowCount(), last + this.#overscan + 1);
    this.#windowEnd = end;
    this.#range = { start, end };
    // A frame is kept by what it stands for: a row on request by its key,
    // wherever that key is now (it moves with it), a held row by its place.
    const retained = new Map<RepeaterKey, RepeaterFrame>();
    for (const entry of this.#frames) {
      const { frame, row, key } = entry;
      const index = this.#lazyItems !== null ? this.#indexOfKey(key) : entry.index;
      if (
        frame &&
        frame.lifecycle !== "disposed" &&
        index >= start &&
        index < end &&
        !rebuild?.has(key) &&
        (this.#lazyItems !== null || row === this.#allRows[index])
      ) {
        entry.index = index;
        retained.set(key, entry);
        continue;
      }
      this.#detach(frame, row);
      this.#releaseRow(row, entry.index, key);
    }
    this.#frames = [];
    this.#visibleRows = [];
    for (let index = start; index < end; index++) {
      const key = this.#keyAt(index);
      const existing = retained.get(key);
      if (existing?.frame) {
        if (horizontal) existing.frame.left(this.#offset(index));
        else existing.frame.top(this.#offset(index));
        if (!this.#measureRows) this.#fixSize(existing.frame, horizontal);
        this.#frames.push(existing);
        this.#visibleRows.push(existing.row);
        continue;
      }
      const row = this.#buildRow(index, key);
      const frame = horizontal
        ? new Box().absolute().left(this.#offset(index)).top(0)
        : new Box().absolute().left(0).right(0).top(this.#offset(index));
      if (this.#measureRows)
        frame.onResize((event) => {
          const size = horizontal ? event.width : event.height;
          if (event.id !== frame.id || size <= 0) return;
          // A row on request the program has not filled yet (a Wren
          // program fills it a turn later) is only its padding: it keeps
          // the estimate until its content arrives and resizes it.
          if (this.#onRequest && row.childNodes.length === 0) return;
          this.#measureRow(key, size);
        });
      else this.#fixSize(frame, horizontal);
      frame.child(row);
      spacer.child(frame);
      this.#frames.push({ frame, row, index, key });
      this.#visibleRows.push(row);
      this.#markRow(row, key);
    }
  }

  /** Every row on request, laid out in flow: a short list with no window. */
  #renderInFlow(rebuild?: ReadonlySet<RepeaterKey>): void {
    const count = this.#rowCount();
    const retained = new Map<RepeaterKey, RepeaterFrame>();
    for (const entry of this.#frames) {
      const index = this.#indexOfKey(entry.key);
      if (
        index >= 0 &&
        entry.row.lifecycle !== "disposed" &&
        !entry.frame &&
        !rebuild?.has(entry.key)
      ) {
        entry.index = index;
        retained.set(entry.key, entry);
        continue;
      }
      this.#detach(entry.frame, entry.row);
      this.#releaseRow(entry.row, entry.index, entry.key);
    }
    this.#frames = [];
    this.#visibleRows = [];
    const fresh: WidgetNode[] = [];
    const fill = this.#rowsFill && this.#onRequest;
    const across = this.#direction.get() === "row";
    for (let index = 0; index < count; index++) {
      const key = this.#keyAt(index);
      const kept = retained.get(key);
      const row = kept?.row ?? this.#buildRow(index, key);
      if (!kept) fresh.push(row);
      if (fill && row instanceof RepeaterRow) {
        // An equal part of the list's length; the row's content may fill it.
        if (across) row.flexRow().items("stretch").widthSizing("fill");
        else row.flexCol().heightSizing("fill");
      }
      this.#frames.push(kept ?? { frame: null, row, index, key });
      this.#visibleRows.push(row);
    }
    this.#windowEnd = count;
    this.#range = { start: 0, end: count };
    const note = this.#emptyNote.children[0];
    this.#replacing = true;
    try {
      super.replaceChildren(note ? [...this.#visibleRows, note] : this.#visibleRows);
    } finally {
      this.#replacing = false;
    }
    this.#rows.set([...this.#visibleRows]);
    for (const row of fresh)
      this.#markRow(
        row,
        requiredValue(
          this.#frames.find((f) => f.row === row),
          "required this.#frames.find((f) => f.row === row)",
        ).key,
      );
  }

  /** A new row on request, from data (`data`), or a held row. */
  #buildRow(index: number, key: RepeaterKey): WidgetNode {
    return this.#onRequest
      ? this.#requestRow(index, key)
      : this.#lazyItems
        ? requiredValue(this.#makeRow, "Repeater lazy row factory is unavailable").call(
            this,
            this.#lazyItems[index],
            index,
          )
        : requiredValue(this.#allRows[index], "required this.#allRows[index]");
  }

  /** A new row's pick look, while the list is picking. */
  #markRow(row: WidgetNode, key: RepeaterKey): void {
    if (this.#selectable.get() && row instanceof Widget)
      row.selected(
        this.#lazyItems ? key === this.#selectedLazyKey.get() : row === this.#selectedRow.get(),
      );
  }

  /** A frame of a row whose size is not measured is the estimated size. */
  #fixSize(frame: Box, horizontal: boolean): void {
    if (horizontal) frame.w(this.#rowEstimate);
    else frame.h(this.#rowEstimate);
  }

  /** The scroll position along the rows' axis. */
  #position(): number {
    return this.#direction.get() === "row" ? this.#scrollLeft : this.#scrollTop;
  }

  #setPosition(value: number): void {
    if (this.#direction.get() === "row") this.#scrollLeft = value;
    else this.#scrollTop = value;
  }

  /** Tells the renderer the scroll position the list keeps now. */
  #scrollToPosition(): void {
    if (this.lifecycle === "mounted") super.scrollTo(this.#scrollLeft, this.#scrollTop);
  }

  /** Keeps the position inside the rows (a list that got shorter). */
  #clampScroll(keepAnchor = false): void {
    const horizontal = this.#direction.get() === "row";
    const viewport = horizontal ? this.#viewportWidth : this.#viewportHeight;
    const total = this.#offset(this.#rowCount());
    const next = Math.min(this.#position(), Math.max(0, total - viewport));
    if (next === this.#position()) return;
    this.#setPosition(next);
    if (!keepAnchor) this.#pinnedIndex = null;
    this.#scrollToPosition();
  }

  /** Scrolls a row into view on the owning clock, so a run of key repeats
   *  scrolls once; dropped when the list unmounts first. A list with no
   *  owning environment yet reveals at once. */
  #reveal(index: number): void {
    const show = () => {
      if (this.#virtual) this.#revealVirtual(index);
      else this.#rows.get()[index]?.scrollIntoView();
    };
    const environment = this.environment;
    if (!environment) {
      show();
      return;
    }
    this.#cancelReveal?.();
    this.#cancelReveal = environment.services.scheduler.microtask(() => {
      this.#cancelReveal = null;
      if (this.environment !== environment || this.lifecycle !== "mounted") return;
      show();
    });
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
    if (this.#spacer && total !== this.#contentSize) {
      this.#contentSize = total;
      for (const handler of this.#sizeHandlers.values()) handler(total);
    }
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
    // localStorage["yore.repeater.measureDebug"]="1" traces each windowed
    // row's new measured size against the estimate.
    flagLog(
      "yore.repeater.measureDebug",
      "repeater-measure",
      "key",
      key,
      "size",
      height,
      "estimate",
      this.#rowEstimate,
    );
    if (height === this.#rowEstimate && !this.#measured.has(key)) return;
    const index = this.#indexOfKey(key);
    if (index < 0) return;
    this.#storeMeasurement(key, index, height);
    this.#sizeSpacer();
    // The row kept under the top edge stays there as rows above it grow.
    if (this.#pinnedIndex !== null) {
      const top = this.#offset(this.#pinnedIndex);
      if (top !== this.#position()) {
        this.#setPosition(top);
        this.#scrollToPosition();
      }
    }
    this.#clampScroll(this.#pinnedIndex !== null);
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

  /**
   * The row a key moves the pick to: a navigation key's (a page is the rows
   * that fit in view), or, with `typing`, the next row whose text starts
   * with the characters typed so far (`rowLabel`). -1: the list's key, with
   * nowhere to go; null: not the list's key (a chord, or a character no row
   * starts with).
   */
  #keyTarget(sample: RepeaterKeySample, typing: boolean): number | null {
    const { shift, alt, ctrl, meta } = sample;
    const current = this.#selectedIndexNow() ?? -1;
    const count = this.#rowCount();
    const key = this.#navigationKey({ key: sample.key, modifiers: { shift, alt, ctrl, meta } });
    if (key) {
      const page =
        key === "PageUp" || key === "PageDown"
          ? listPageSize(listViewportHeight(this), this.#pageRowSize())
          : 1;
      return listNavigationIndex(key, current, count, page);
    }
    if (!typing || alt || ctrl || meta || sample.key.length !== 1 || !/\S/.test(sample.key))
      return null;
    const places = Array.from({ length: count }, (_, index) => index);
    const found = this.#typeAhead.find(
      sample.key,
      places,
      current,
      (index) => this.rowLabel(index, this.#keyAt(index)) ?? "",
    );
    return found < 0 ? null : found;
  }

  /** One row's size along the rows, for a page: the estimate in a windowed
   *  list, else the first row's measured size. */
  #pageRowSize(): number {
    if (this.#virtual) return this.#rowEstimate;
    const first = this.#lazyItems ? this.#frames[0]?.row : this.#rows.get()[0];
    if (!first || first.lifecycle !== "mounted") return 0;
    const size = first.measure();
    return this.#direction.get() === "row" ? size.width : size.height;
  }

  /** The row built now at a place, or null (a windowed row out of view). */
  #builtRowAt(index: number): WidgetNode | null {
    if (this.#lazyItems) {
      const key = this.#keyAt(index);
      return this.#frames.find((frame) => frame.key === key)?.row ?? null;
    }
    return (this.#virtual ? this.#allRows : this.#rows.get())[index] ?? null;
  }

  /**
   * Moves the pick as the list's own keys would — Up/Down/Home/End/PageUp/
   * PageDown (a page is the rows in view), or characters typed (the next
   * row whose text starts with them) — and scrolls the row into view, as a
   * pick made in code: it is not reported. For a list another control drives
   * (a drop-down's open list follows the keys its button holds). A chord is
   * not the list's. True when the key is the list's.
   */
  moveByKey(sample: RepeaterKeySample): boolean {
    return untrack(() => {
      const next = this.#keyTarget(sample, true);
      if (next === null) return false;
      if (next >= 0) {
        this.#selectIndex(next);
        this.#reveal(next);
      }
      return true;
    });
  }

  /**
   * The text typing matches a row by: the row's accessible name, else its
   * first text, depth first — of a row built now (a windowed list's rows out
   * of view have none). A list whose rows stand for items with labels (a
   * ListView's) answers from the item, built or not.
   */
  protected rowLabel(index: number, key: RepeaterKey): string | null {
    const label = this.#rowBehavior?.label(index, key);
    if (label !== undefined) return label;
    const row = this.#builtRowAt(index);
    return row ? rowText(row) : null;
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
      const index = this.#selectedIndexNow();
      for (const fn of this.#change.values()) fn(index);
    });
  }

  #fireActivate(index: number): void {
    for (const fn of this.#activate.values()) fn(index);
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
   * child API remains available separately for callers that own row widgets.
   *
   * @wren-ts-only The renderer needs a row widget synchronously as it enters view; a Wren
   * worker cannot answer a widget factory during that render. Wren uses the existing child
   * methods.
   */
  data<T>(items: readonly T[], makeRow: (item: T, index: number) => WidgetNode): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      const started = performance.now();
      this.#releaseFrames();
      for (const row of this.#allRows) if (row.lifecycle !== "disposed") row.dispose();
      this.#lazyItems = null;
      this.#onRequest = false;
      this.#inFlow = false;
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
   * and clears when the key leaves. Each key appears once. A list bound to
   * Items (`items(source)`) owns its keys: keys given here replace them
   * until the items next change, when the list sends its own again.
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
      const started = performance.now();
      this.#setRowsOnRequest([...keys], keys.length);
      // localStorage["yore.repeater.keysDebug"]="1" times each change of keys
      // (a program's list posts every key on each change of its items).
      flagLog(
        "yore.repeater.keysDebug",
        "repeater-keys",
        "count",
        keys.length,
        "ms",
        Math.round((performance.now() - started) * 10) / 10,
      );
      return this;
    });
  }

  /** The key of each row, in order (a list with only a count: its indexes). */
  getRowKeys(): readonly RepeaterKey[] {
    if (this.#keys) return [...this.#keys];
    return Array.from({ length: this.#rowCount() }, (_, index) => index);
  }

  /**
   * Changes the keys of the rows on request in one place: the `removed`
   * keys from `at` go and `keys` take their place, as `rowKeys` with the
   * whole list would. A program whose items changed in one place (an
   * append, a removal, an insert) sends only the keys that came or went,
   * not every key. The rows must have keys already (`rowKeys`), and
   * `expected` is how many the caller last gave them: a list whose keys
   * someone else changed since (another `rowKeys` or `rowCount`) refuses
   * the splice rather than splicing keys it does not hold. A list bound to
   * Items (`items(source)`) owns its keys and splices them itself.
   *
   * @example
   * ```wren
   * import "gui/lists" for Repeater
   * import "gui/toolkit" for Text
   * var list = Repeater.new()
   * list.onRowNeeded {|e| e.row.child(Text.new("Item %(e.key)")) }
   * list.onRowReleased {|e| e.row.dispose() }
   * list.rowKeys = ["ada", "grace"]
   * list.spliceRowKeys(1, 0, ["alan"], 2)
   * System.print(list.rowKeys) //> [ada, alan, grace]
   * ```
   */
  spliceRowKeys(at: number, removed: number, keys: readonly RepeaterKey[], expected: number): this {
    return untrack(() => {
      const started = performance.now();
      const old = this.#keys;
      if (!old || !this.#onRequest)
        throw new Error(
          "Repeater.spliceRowKeys: the rows have no keys yet (give them with rowKeys).",
        );
      if (expected !== old.length)
        throw new Error(
          `Repeater.spliceRowKeys: the caller expected ${String(expected)} rows, but the list has ${String(old.length)} (its keys were changed since; give them whole with rowKeys).`,
        );
      if (
        !Number.isInteger(at) ||
        !Number.isInteger(removed) ||
        at < 0 ||
        removed < 0 ||
        at + removed > old.length
      )
        throw new RangeError(
          `Repeater.spliceRowKeys: no ${String(removed)} keys at ${String(at)} (the list has ${String(old.length)}).`,
        );
      // Checked before anything changes: a key given twice is the caller's bug.
      const coming = new Set<RepeaterKey>();
      for (const key of keys) {
        const place = this.#keyIndex.get(key);
        if (coming.has(key) || (place !== undefined && (place < at || place >= at + removed)))
          throw new Error(`Repeater.spliceRowKeys: the key ${JSON.stringify(key)} is given twice`);
        coming.add(key);
      }
      const next = [...old.slice(0, at), ...keys, ...old.slice(at + removed)];
      const index = new Map(this.#keyIndex);
      for (let i = at; i < at + removed; i++)
        index.delete(requiredValue(old[i], "required old[i]"));
      // Only the places from `at` on change (none before it).
      const end = removed === keys.length ? at + keys.length : next.length;
      for (let i = at; i < end; i++) index.set(requiredValue(next[i], "required next[i]"), i);
      this.#setRowsOnRequest(next, next.length, index, end > at + keys.length || removed > 0);
      flagLog(
        "yore.repeater.keysDebug",
        "repeater-keys",
        "splice at",
        at,
        "removed",
        removed,
        "added",
        keys.length,
        "count",
        next.length,
        "ms",
        Math.round((performance.now() - started) * 10) / 10,
      );
      return this;
    });
  }

  /** Gives the rows on request their keys (null: keyed by index) and count.
   *  `index` is each key's place when the caller has it (spliceRowKeys);
   *  `moved` false when no kept key changed its place (only added ones). */
  #setRowsOnRequest(
    keys: RepeaterKey[] | null,
    count: number,
    given?: Map<RepeaterKey, number>,
    moved = true,
  ): void {
    // Checked before anything changes: a key given twice is the caller's bug.
    const index = given ?? keyPlaces(keys);
    const picked = this.#selectedLazyKey.get();
    // A pick waiting for its key leaves without a report: it was no row.
    const pickedShown =
      picked !== null && this.#lazyItems !== null && this.#indexOfKey(picked) >= 0;
    const starting = !this.#onRequest;
    if (starting) {
      this.#releaseFrames();
      for (const row of this.#allRows) if (row.lifecycle !== "disposed") row.dispose();
      this.#allRows = [];
      this.#lazyItems = null;
      this.#setKeys(null);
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
    // In flow or windowed, as the list asks for this many rows.
    const inFlow = this.inFlowRows(count);
    if (starting || inFlow !== this.#inFlow) this.#useLayout(inFlow);
    // Keyed rows move: their sizes go to their new places.
    if ((keys || wasKeyed) && moved) this.#rebuildMeasurements();
    else this.#ensureMeasureCapacity();
    this.#sizeSpacer();
    this.#renderWindow();
  }

  /** Lays the rows on request out in flow (every row built) or windowed
   *  (a spacer the rows in view sit in). The rows built so far go back. */
  #useLayout(inFlow: boolean): void {
    this.#releaseFrames();
    this.#inFlow = inFlow;
    if (!inFlow) {
      this.#startVirtual([]);
      return;
    }
    const spacer = this.#spacer;
    this.#spacer = null;
    this.#virtual = false;
    this.#contentSize = -1;
    const note = this.#emptyNote.children[0];
    this.#replacing = true;
    try {
      super.replaceChildren(note ? [note] : []);
    } finally {
      this.#replacing = false;
    }
    spacer?.dispose();
    this.#rows.set([]);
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
   * @wren-template across=direction:row picks=rowsSelectable fills=rowsFill
   */
  onRowNeeded(handler: (request: RepeaterRowRequest) => void): this {
    this.#rowNeeded.add(handler);
    return this;
  }

  /**
   * A row left the view (or the list): `e.row` is the program's again, to
   * dispose with whatever it built for it.
   */
  onRowReleased(handler: (request: RepeaterRowRequest) => void): this {
    this.#rowReleased.add(handler);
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

  /**
   * Windows the rows: only the ones near the view exist. `estimateSize` is
   * a row's size until it is shown; with `measureRows` each row shown is
   * measured (rows of varying size), else every row is that size.
   * `overscan` rows are kept ready beyond each edge of the view (8 by
   * default).
   *
   * @example
   * ```wren
   * import "gui/lists" for Repeater
   * import "gui/toolkit" for Text
   * var list = Repeater.new().virtual({"estimateSize": 20})
   * list.onRowNeeded {|e| e.row.child(Text.new("Row %(e.index)")) }
   * list.onRowReleased {|e| e.row.dispose() }
   * list.rowCount = 1000
   * System.print(list.estimatedRowSize) //> 20
   * ```
   */
  virtual(options: ListVirtualOptions): this {
    return untrack(() => {
      this.#rowEstimate = Math.max(1, options.estimateSize);
      this.#overscan = Math.max(0, Math.floor(options.overscan ?? 8));
      this.#measureRows = options.measureRows ?? false;
      this.#resetMeasurements();
      if (this.#onRequest) {
        const inFlow = this.inFlowRows(this.#rowCount());
        if (inFlow !== this.#inFlow) this.#useLayout(inFlow);
        else this.#releaseFrames();
      } else if (!this.#virtual && !this.#lazyItems && this.#rows.get().length)
        this.#startVirtual([...this.#rows.get()]);
      else this.#releaseFrames();
      this.#sizeSpacer();
      this.#clampScroll();
      this.#renderWindow();
      return this;
    });
  }

  /** Scrolls so the row at `index` is at the top (as far as the rows go);
   *  true when the list moved. */
  scrollToIndex(index: number): boolean {
    return untrack(() => {
      const count = this.#rowCount();
      if (!count) return false;
      const target = Math.max(0, Math.min(count - 1, Math.floor(index)));
      if (!this.#virtual) {
        this.#rows.get()[target]?.scrollIntoView();
        return true;
      }
      const horizontal = this.#direction.get() === "row";
      const viewport = horizontal ? this.#viewportWidth : this.#viewportHeight;
      this.#pinnedIndex = null;
      this.#setPosition(
        Math.min(this.#offset(target), Math.max(0, this.#offset(count) - viewport)),
      );
      this.#renderWindow();
      const result = this.invokeRenderer({
        type: "scroll-to",
        id: this.id,
        left: this.#scrollLeft,
        top: this.#scrollTop,
      });
      return result.type === "scrolled" && result.moved;
    });
  }

  /** Scrolls the row at `index` into view by the nearest edge (no scroll
   *  when it is in view already), whether or not it is built now: a
   *  program's keyboard choice (a palette's arrow keys) follows it. */
  revealIndex(index: number): void {
    untrack(() => {
      const count = this.#rowCount();
      if (!count) return;
      const target = Math.max(0, Math.min(count - 1, Math.floor(index)));
      if (this.#virtual) this.#revealVirtual(target);
      else this.#rows.get()[target]?.scrollIntoView();
    });
  }

  /** Puts the row at `index` under the top edge again, with the sizes the
   *  rows had (`sizes`, by index), after the list was built anew: a
   *  transcript that keeps its place. The row stays there while rows above
   *  it are measured, until the reader scrolls. */
  restoreTop(index: number, sizes: readonly number[]): void {
    untrack(() => {
      const count = this.#rowCount();
      if (!count || !this.#virtual) return;
      if (this.#measureRows && this.#lazyItems) {
        for (let i = 0; i < count; i++) {
          const size = sizes[i] ?? 0;
          if (size > 0) this.#storeMeasurement(this.#keyAt(i), i, size);
        }
        this.#sizeSpacer();
      }
      this.scrollToIndex(index);
      this.#pinnedIndex = Math.max(0, Math.min(count - 1, Math.floor(index)));
    });
  }

  /** The rows' total size changed (a windowed list): its height in a
   *  column, its width in a row. */
  onContentHeightChange(handler: (height: number) => void): this {
    this.#sizeHandlers.add(handler);
    return this;
  }

  /** The rows that exist now (a windowed list; every row otherwise). */
  visibleRange(): IndexRange {
    return this.#virtual ? { ...this.#range } : { start: 0, end: this.#rowCount() };
  }

  override scrollTo(left: number, top: number): this {
    if (!this.#virtual) return super.scrollTo(left, top);
    const position = this.#direction.get() === "row" ? left : top;
    const next = Math.max(0, position);
    if (next !== this.#position()) {
      this.#setPosition(next);
      this.#renderWindow();
    }
    return super.scrollTo(this.#scrollLeft, this.#scrollTop);
  }

  /** Installs the behavior of a list whose rows supply their own selection styling. */
  protected setRowBehavior(behavior: RepeaterRowBehavior): void {
    this.#rowBehavior = behavior;
  }

  /** The row a row on request is built in: a subclass's own kind of row. */
  protected makeRow(index: number, key: RepeaterKey): RepeaterRow {
    return this.#rowBehavior?.makeRow(index, key) ?? makeRepeaterRow();
  }

  /** Gives a row the pick looks while the rows may be picked (or takes
   *  them off): a subclass whose rows carry their own looks leaves them. */
  protected dressRow(row: RepeaterRow, picking: boolean): void {
    if (!this.#rowBehavior) dressRepeaterRow(row, picking);
  }

  /** Whether that many rows on request are laid out in flow, every one
   *  built, instead of windowed (never, here: a subclass keeps a short list
   *  unwindowed). Asked whenever the rows change. */
  protected inFlowRows(count: number): boolean {
    if (this.#rowsFill) return true;
    return this.#rowBehavior?.inFlow(count) ?? false;
  }

  /** A row on request went back (`onRowReleased` has been told): `taken`
   *  when someone listens, and so disposes it. A subclass that builds its
   *  own rows disposes those nobody took. */
  protected rowReleased(request: RepeaterRowRequest, taken: boolean): void {
    this.#rowBehavior?.released(request, taken);
  }

  /** Whether a press picks its row as the button goes down (here), or as
   *  the press completes. */
  protected pickOnPress(): boolean {
    return this.#rowBehavior?.pickOnPress() ?? true;
  }

  /** The rows built now with those keys are given back and asked for
   *  again: their items changed. */
  protected refreshRows(keys: ReadonlySet<RepeaterKey>): void {
    if (!keys.size || !this.#onRequest) return;
    if (!this.#frames.some((entry) => keys.has(entry.key))) return;
    untrack(() => {
      this.#renderWindow(keys);
    });
  }

  /** The key of the row at a place (its index, for a list with only a count). */
  protected rowKeyAt(index: number): RepeaterKey {
    return this.#keyAt(index);
  }

  #requestRow(index: number, key: RepeaterKey): RepeaterRow {
    const row = this.makeRow(index, key);
    this.dressRow(row, this.#selectable.get());
    const request = { index, key, row };
    for (const fn of this.#rowNeeded.values()) fn(request);
    return row;
  }

  /** A designer's default rows are rows by key: each shows its label (a
   *  ListView's default row draws the key's text). */
  protected override designRowsChanged(rows: DesignRows | null): void {
    if (rows?.kind === "default") this.rowKeys(rows.labels);
    else super.designRowsChanged(rows);
  }

  override replaceChildren(children: readonly WidgetNode[]): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    return untrack(() => {
      if (this.#lazyItems) {
        this.#releaseFrames();
        this.#lazyItems = null;
        this.#onRequest = false;
        this.#inFlow = false;
        this.#setKeys(null);
        this.#makeRow = null;
        this.#lazyCount.set(0);
      }
      // Rows of its own are picked by row: a pick that was waiting for a
      // key (`selectedKey` before any rows) does not outlive them.
      this.#selectedLazyKey.set(null);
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
      if (!this.#replacing && this.#rows.get().length >= 100) {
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
      // A row goes before the empty note; a replacement places the note itself.
      const note = this.#emptyNote.children[0];
      const at = note && !this.#replacing ? Math.min(index, this.childNodes.indexOf(note)) : index;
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
          if (row instanceof RepeaterRow) this.dressRow(row, value);
      if (value) this.paintState("focus", new Style().focusRing());
      else {
        this.paintState("focus", new Style());
        for (const row of this.#rows.get()) if (row instanceof Widget) row.selected(false);
      }
      return this;
    });
  }

  /**
   * Whether the rows share the list's height equally (its width when they
   * run across) instead of each taking its own size. Every row is built and
   * laid out in flow, so keep it for short lists: a month's six weeks fill
   * the month however tall the window is.
   *
   * @wren-design label=Rows_Fill
   */
  rowsFill(value = true): this {
    return untrack(() => {
      if (value === this.#rowsFill) return this;
      this.#rowsFill = value;
      if (this.#onRequest) {
        const inFlow = this.inFlowRows(this.#rowCount());
        if (inFlow !== this.#inFlow) this.#useLayout(inFlow);
        this.#renderWindow(value ? undefined : new Set(this.#frames.map(({ key }) => key)));
      }
      return this;
    });
  }

  /** Whether the rows share the list's length. */
  isRowsFill(): boolean {
    return this.#rowsFill;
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
   * count, and a program whose items move sets it again. A place the list
   * does not have (past its rows, or any place before it has rows) is
   * refused with an error; a pick made before its row arrives is
   * `selectedKey`'s.
   */
  selectedIndex(index: number | null): this {
    // A change, not a read: a caller building rows inside its own effect
    // must not come to depend on them.
    untrack(() => {
      checkRowPlace(index, this.#rowCount());
      this.#selectIndex(index);
    });
    return this;
  }

  // The engine's own pick reads and writes: a subclass that overrides the
  // public selectedIndex never stands in for them.
  #selectIndex(index: number | null): void {
    if (this.#lazyItems) {
      this.#selectedLazyKey.set(
        index !== null && index >= 0 && index < this.#rowCount() ? this.#keyAt(index) : null,
      );
      return;
    }
    const row = index === null ? null : (this.#rows.get()[index] ?? null);
    this.#selectedRow.set(row);
    this.#selectedLazyKey.set(null);
  }

  /** Its row widgets, in order: every one it holds, whether or not it is
   *  drawn now (a long list draws only the rows near the view). Rows on
   *  request (`rowCount`) are only the ones built now, near the view. */
  getRowWidgets(): readonly WidgetNode[] {
    if (this.#onRequest) return [...this.#visibleRows];
    return this.#virtual ? [...this.#allRows] : this.#rows.get();
  }

  /** The index of the picked row, or null. */
  getSelectedIndex(): number | null {
    return this.#selectedIndexNow();
  }

  #selectedIndexNow(): number | null {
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
      if (!this.#lazyItems && this.#rowCount() > 0) {
        this.#selectIndex(typeof key === "number" ? key : null);
        return this;
      }
      // Kept even while no row has it: the pick waits for its key (a pick
      // made before the rows arrive).
      this.#selectedLazyKey.set(key);
      return this;
    });
  }

  /** The key of the picked row (or of a pick waiting for its row), or null. */
  getSelectedKey(): RepeaterKey | null {
    if (this.#lazyItems || this.#rowCount() === 0) return this.#selectedLazyKey.get();
    return this.#selectedIndexNow();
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
    this.#change.add(handler);
    return this;
  }

  /**
   * The user activated a row: Enter on the picked row, or a double-click.
   *
   * @wren-design
   */
  onItemActivate(handler: (index: number) => void): this {
    this.#activate.add(handler);
    return this;
  }
}
