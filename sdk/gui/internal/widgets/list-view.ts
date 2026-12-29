// Retained ListView widget: the one list of rows (toolkit consolidation PR
// 4; it replaced List, ListBox, SelectList, VirtualList and ListRow). It is
// the list engine (Repeater: rows kept by key, windowing, measuring, the
// pick, the keys, Enter and the double-click) with the ListViewItem row on
// top: items in, rows out (the default row, or a program's own row asked
// for on request).

import { Style } from "../style.ts";
import { type Run, run } from "../../styled-text.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import {
  effect,
  root as ownerRoot,
  signal,
  untrack,
  type ReadSignal,
} from "../../../std/signal.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import {
  ListViewRow,
  defaultRowLabel,
  makeListViewRow,
  rowLabel,
  whenDefaultRow,
} from "./list-view-row.ts";
import {
  Repeater,
  type ListVirtualOptions,
  type RepeaterKey,
  type RepeaterRowRequest,
} from "./repeater.ts";
import { RepeaterRow } from "./repeater-row.ts";
import { Text } from "./text.ts";
import { type DesignRows, type Widget, accentColor, foregroundColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Listeners, subscribed, uncaptured } from "../listeners.ts";
import { declarePickSource } from "../pick-sources.ts";

export type { IndexRange, ListVirtualOptions } from "./repeater.ts";

/** A row's identity: a string or a number. */
export type ListKey = string | number;

/** An item: a row's key, and what the default row draws — a label, with a glyph before it,
 *  a dim detail and a key hint after it, matched characters marked. */
export interface ListViewItem<K extends ListKey = ListKey> {
  /** What tells the row apart: its key. */
  readonly id: K;
  /** The row's text. */
  readonly label: string;
  /** A widget before the label (a glyph). */
  readonly leading?: WidgetNode;
  /** Dims the row. */
  readonly muted?: boolean;
  /** Dim text at the row's right. */
  readonly detail?: string;
  /** A key hint after the detail. */
  readonly shortcut?: string;
  /** The label's matched characters, bolded (a filter's hits). */
  readonly marks?: readonly number[];
}

/** A row a list asks its program to fill (`onRowNeeded`). */
export interface ListViewRowRequest<K extends ListKey = ListKey> {
  /** The row's key: its item's `id`. */
  readonly key: K;
  /** Where the row is in the list when it is asked for. */
  readonly index: number;
  /** The row to fill: its content goes in with `child`, and it has
   *  `leading`/`trailing` slots and a `rule`. */
  readonly row: ListViewRow;
}

/** Constructs a string-keyed list for a palette with its row template installed. */
export let makePaletteList: (fill: (request: ListViewRowRequest) => void) => ListView<string>;

/** Above this many rows a list windows itself: only the rows near the
 *  view are built (below it every row is, laid out in flow). */
export const AUTO_VIRTUAL_ROWS = 400;

/** A label as one line of text, its marked characters bold in the accent.
 *  Runs of one text, never a Text each: a Text of its own drops the space a
 *  piece starts or ends with. */
export function markedLabel(label: string, marks: readonly number[]): (string | Run)[] {
  const set = new Set(marks);
  const runs: { text: string; marked: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const marked = set.has(i);
    const last = runs.at(-1);
    if (last && last.marked === marked) last.text += label.charAt(i);
    else runs.push({ text: label.charAt(i), marked });
  }
  return runs.map((part) => (part.marked ? run(part.text).bold().color(accentColor()) : part.text));
}

/** The most of a row's width its detail may take (the label keeps the rest). */
const MAX_DETAIL = "60%";

/** How much more readily a row's detail shrinks than its label. */
const DETAIL_SHRINK = 12;

/** The default row: a compact one-line row for a ListViewItem or a string. */
class ItemRow extends ListViewRow {
  readonly #item = signal<ListViewItem>({ id: "", label: "" });
  readonly #label = rowLabel();
  #leading: WidgetNode | null = null;
  #detail: Text | null = null;
  #shortcut: Text | null = null;
  #muted = false;

  constructor(item: ListViewItem) {
    super();
    this.#item.set(item);
    this.itemLook().child(this.#label);
    // In a root of its own, ended with the row: the row is built inside
    // whatever effect changed the list's rows, whose next run must not
    // dispose this one.
    ownerRoot((dispose) => {
      this.own(dispose);
      effect(() => {
        const next = this.#item.get();
        if (next.marks?.length) {
          // localStorage["yore.list.markedLabelDebug"]="1" traces fuzzy label updates.
          flagLog("yore.list.markedLabelDebug", "list-marked-label", next.label, next.marks);
          this.#label.text(markedLabel(next.label, next.marks));
        } else {
          this.#label.text(next.label);
        }
        this.#replaceDetail(next.detail ?? null);
        this.#replaceShortcut(next.shortcut ?? null);
        // Rows that never dim never carry an opacity at all.
        if (next.muted || this.#muted) this.opacity(next.muted ? 0.45 : 1);
        this.#muted = !!next.muted;
        this.#replaceLeading(next.leading ?? null);
      });
    });
  }

  update(item: ListViewItem): void {
    this.#item.set(item);
  }

  #replaceDetail(text: string | null): void {
    if (text === null) {
      this.#detail?.dispose();
      this.#detail = null;
      return;
    }
    if (!this.#detail) {
      this.#detail = new Text()
        .style("inline")
        .size(12)
        .foreground(foregroundColor(0.5))
        .ellipsis()
        .minW(0)
        .nowrap()
        // A long detail gives up width before the label does: it never takes
        // more than MAX_DETAIL of the row, so the label keeps the rest.
        .maxW(MAX_DETAIL)
        .shrink(DETAIL_SHRINK);
      this.#label.growAuto();
      const hint = this.#shortcut ? this.childNodes.indexOf(this.#shortcut) : -1;
      if (hint >= 0) this.insert(this.#detail, hint);
      else this.child(this.#detail);
    }
    this.#detail.text(text);
  }

  #replaceShortcut(text: string | null): void {
    if (text === null) {
      this.#shortcut?.dispose();
      this.#shortcut = null;
      return;
    }
    if (!this.#shortcut) {
      this.#shortcut = new Text()
        .style("inline")
        .size(12)
        .foreground(foregroundColor(0.55))
        .flexNone()
        .nowrap()
        .mL(8);
      this.#label.growAuto();
      this.child(this.#shortcut);
    }
    this.#shortcut.text(text);
  }

  #replaceLeading(next: WidgetNode | null): void {
    if (next === this.#leading) return;
    if (this.#leading) this.#leading.dispose();
    this.#leading = next;
    if (next) this.insert(next, 0);
  }
}

/** A row built now: what its item said, and the end of a program's scope. */
type BuiltRow = { row: RepeaterRow; signature: string; end: (() => void) | null };

// A program's row shows what its item says, so a changed item asks for a
// new one. The item is compared by what it says, not by object: a Wren
// program's items cross as new objects every time it sets them.
const leadingIds = new WeakMap<WidgetNode, number>();
let nextLeading = 1;
function itemSignature(item: ListViewItem | undefined): string {
  if (!item) return "";
  let leading = 0;
  if (item.leading) {
    leading = leadingIds.get(item.leading) ?? nextLeading++;
    leadingIds.set(item.leading, leading);
  }
  return JSON.stringify([
    item.label,
    item.detail ?? null,
    item.shortcut ?? null,
    !!item.muted,
    item.marks ?? null,
    leading,
  ]);
}

/** An item as the default row draws it (a row given by key alone shows its key). */
function asItem(item: ListViewItem | undefined, key: RepeaterKey): ListViewItem {
  return item ?? { id: key, label: String(key) };
}

/** The keys a focused list acts on itself (only while its rows are
 *  choices; Enter too while someone hears the double-click): every other
 *  plain key reaches the window's commands. */
const LIST_VIEW_KEYS: readonly string[] = [
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
];

/**
 * A list of rows, one per item: a `ListViewItem` (an id, a label and, when
 * given, a glyph, a dim detail, a key hint and marked characters) that the
 * default row draws, or a row the program fills itself (`onRowNeeded`).
 * In Wren a list is filled from any items with `items(source)`: each row
 * shows the item's text, or is the row a block makes. One row is the `value`
 * (its key), moved by click or the arrow keys and reported by `onChange`;
 * `onItemDoubleClick` reports a double-click or Enter. It is a Repeater
 * with the ListViewItem row: rows are kept by key, and a long list windows
 * its rows (`virtual`, or by itself past `AUTO_VIRTUAL_ROWS` rows) and keeps
 * `scrollToIndex`, `visibleRange` and `restoreTop` for a transcript that
 * follows its tail.
 *
 * @example
 * ```wren
 * import "gui/lists" for ListView
 * import "std/signal" for Signal
 * var fruit = Signal.new(["pear", "apple", "fig"])
 * var list = ListView.new().items(fruit)
 * list.selectedItem = "fig"
 * System.print(list.selectedItem) //> fig
 * System.print(list.selectedIndex) //> 2
 * ```
 *
 * @example
 * ```ts
 * import { ListView, Text, signal, type ListViewItem } from "../../sdk/gui/toolkit.ts";
 * const picked = signal<string | null>(null);
 * const names = new ListView<string>([
 *   { id: "ada", label: "Ada", detail: "1815" },
 *   { id: "grace", label: "Grace", detail: "1906" },
 * ])
 *   .bindValue(picked)
 *   .onChange((id) => { if (typeof id === "string") picked.set(id); });
 * const lines = signal<ListViewItem<string>[]>([{ id: "1", label: "ready" }]);
 * const log = new ListView<string>().virtual({ estimateSize: 20 }).bindRows(lines);
 * log.onRowNeeded(({ key, row }) =>
 *   row.child(new Text(lines.get().find((line) => line.id === key)?.label ?? "").style("code")),
 * );
 * ```
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Text
 * import "gui/lists" for ListView
 * var people = {"ada": "Ada Lovelace", "grace": "Grace Hopper"}
 * var list = ListView.new([{"id": "ada", "label": "Ada"}, {"id": "grace", "label": "Grace"}])
 * list.onRowNeeded {|e| e.row.rule().child(Text.new(people[e.key])) }
 * ```
 *
 * @wren-control icon=list-box size=120x90 min=30x24 rows=empty,bordered omit=direction,rowsSelectable,SelectionChange,ItemActivate event=Change order=100
 * @wren-category Lists
 * @wren-container
 */
export class ListView<K extends ListKey = ListKey> extends Repeater {
  static {
    makePaletteList = (fill) => {
      const list = new ListView<string>();
      list.#setRowTemplate(fill);
      return list;
    };
  }

  /** The widget kind of a list view. */
  override readonly kind = "list";
  // The items behind the rows.
  #items: readonly ListViewItem[] = [];
  /** The picked key, kept while its key is out of the rows (it is picked
   *  again when it comes back). */
  #value: ListKey | null = null;
  #fillRow: ((request: ListViewRowRequest) => void) | null = null;
  #selectOnPress = false;
  #ruled = false;
  /** The list took the window's size for a program's rows. */
  #programFace = false;
  /** The text size the list last gave itself (its face). A size the program
   *  set since is the program's, and a change of face leaves it alone. */
  #faceSize: number | "inherit" = 16;
  #picking = true;
  /** Someone hears the double-click, so Enter is the list's key too. */
  #activating = false;
  readonly #keyChanges = new Listeners<(value: ListKey) => void>();
  readonly #built = new Map<RepeaterKey, BuiltRow>();
  /** Set while the list changes its own rows: a pick whose key leaves
   *  them is kept, not let go. */
  #ownUpdate = false;
  /** Windowed because the program asked (`virtual`) or the list grew past
   *  AUTO_VIRTUAL_ROWS (it stays windowed). */
  #windowed = false;

  /** Makes a list of those items. */
  constructor(items: readonly ListViewItem<K>[] = []) {
    super();
    this.setRowBehavior({
      makeRow: (index, key) => this.#makeListRow(index, key),
      // Default rows have a label even offscreen. Program rows use their rendered text.
      label: (index, key) =>
        this.#fillRow ? undefined : asItem(this.#itemAt(index, key), key).label,
      inFlow: (count) => {
        if (count > AUTO_VIRTUAL_ROWS) this.#windowed = true;
        return !this.#windowed;
      },
      pickOnPress: () => this.#selectOnPress || this.isDraggable(),
      released: (request, taken) => {
        this.#releaseListRow(request, taken);
      },
    });
    this.p(0).border(foregroundColor(0.35)).size(this.#faceSize).relative().rowsSelectable(true);
    this.#claimKeys();
    super.onRowNeeded((request) => {
      this.#fill(request);
    });
    this.onSelectionChange(() => {
      this.#picked();
    });
    // A row the user picks opens it: on a phone, the layout shows it.
    declarePickSource(this, (listener) => {
      this.#keyChanges.add(() => {
        listener({ branch: false });
      });
    });
    this.#setItems(items);
  }

  // ── Items ────────────────────────────────────────────────────────────────

  /** Replaces the rows: items the default row draws. */
  rows(value: readonly ListViewItem<K>[]): this {
    this.#setItems(value);
    return this;
  }

  /** Replaces the list by string keys for a program that fills visible rows
   *  with `onRowNeeded`. A parallel version string changes when the program's
   *  data for a row changes, so that row is requested again. The two string
   *  lists cross a scripting bridge in one call instead of one item map per
   *  row.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * import "gui/lists" for ListView
   * var list = ListView.new().onRowNeeded {|e| e.row.child(Text.new("%(e.key)")) }
   * list.keys(["ada", "grace"], ["Ada Lovelace", "Grace Hopper"])
   * ``` */
  keys(values: readonly string[], versions?: readonly string[]): this {
    if (versions && versions.length !== values.length)
      throw new Error("ListView.keys: versions must match keys");
    this.#setItems(values.map((id, i) => ({ id, label: versions?.[i] ?? id })));
    return this;
  }

  /** The rows' items. */
  getRows(): readonly ListViewItem[] {
    return this.#items;
  }

  /** `rows()` that follows a signal. */
  bindRows(value: ReadSignal<readonly ListViewItem<K>[]>): this {
    return this.own(effect(() => this.rows(value.get())));
  }

  /**
   * Draws the rows as the program's own: for each row it shows, the list
   * hands the program a `ListViewRow` to fill (`e.row`, with the row's `key`
   * and `index`), and keeps it while the row's item says the same. A long
   * list asks only for the rows in view (`virtual`). A row whose item
   * changes — another label, detail, key hint, mark or glyph — is asked for
   * again; content that follows the program's own data can bind to it.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Text
   * import "gui/lists" for ListView
   * var list = ListView.new([{"id": 1, "label": "One"}, {"id": 2, "label": "Two"}])
   * list.onRowNeeded {|e| e.row.child(Text.new("Row %(e.key)")) }
   * ```
   *
   * @wren-template default=defaultRow
   */
  override onRowNeeded(handler: (request: ListViewRowRequest) => void): this {
    const previous = this.#fillRow;
    uncaptured(() => {
      this.#setRowTemplate(handler);
    });
    subscribed(() => {
      if (this.#fillRow !== handler || this.lifecycle === "disposed") return;
      if (previous) {
        this.#setRowTemplate(previous);
        return;
      }
      this.#fillRow = null;
      this.#defaultFace();
      this.refreshRows(new Set(this.#built.keys()));
    });
    return this;
  }

  /** Installs the template that fills visible rows. */
  #setRowTemplate(handler: (request: ListViewRowRequest) => void): void {
    this.#fillRow = handler;
    // The 16px list-box face is the default row's; a program's rows read
    // the size their window gives them, as the standalone rows they replaced did.
    this.#face("inherit");
    this.#programFace = true;
    // Every row is built again, as the program's.
    this.refreshRows(new Set(this.#built.keys()));
  }

  /**
   * The row a list shows for an item when it is given no row of its own:
   * the item's text, as the default row draws a label.
   *
   * @example
   * ```wren
   * import "gui/lists" for ListView
   * var list = ListView.new()
   * System.print(list.defaultRow("Ada").text) //> Ada
   * ```
   */
  defaultRow(label: string): Widget {
    return defaultRowLabel(label);
  }

  /** A designer's template rows are a program's rows, drawn at the size
   *  their window gives them as `onRowNeeded`'s are (the run's face); its
   *  default rows, and none, at the list-box face. */
  protected override designRowsChanged(rows: DesignRows | null): void {
    if (rows?.kind === "template") {
      this.#face("inherit");
      this.#programFace = true;
    } else this.#defaultFace();
    super.designRowsChanged(rows);
  }

  /** The key of the item at `index`. */
  keyAt(index: number): ListKey | null {
    return this.#items[index]?.id ?? null;
  }

  /** The index of the item with key `id`, or -1. */
  indexOfKey(id: ListKey): number {
    return this.#items.findIndex((item) => item.id === id);
  }

  /** The item at a row's place, when it is the row's (rows given by key
   *  alone, `rowKeys`, have none). */
  #itemAt(index: number, key: RepeaterKey): ListViewItem | undefined {
    const item = this.#items[index];
    return item?.id === key ? item : undefined;
  }

  /** The list-box face the default rows are drawn at, back after a
   *  program's rows took the window's size (`onRowNeeded`). */
  #defaultFace(): void {
    if (!this.#programFace) return;
    this.#programFace = false;
    this.#face(16);
  }

  /** Changes the list's face size, unless the program set a size of its
   *  own (a Wrench form's Font row): that one stays. */
  #face(size: number | "inherit"): void {
    if (this.state.paint.typography?.size === this.#faceSize) this.size(size);
    this.#faceSize = size;
  }

  #setItems(items: readonly ListViewItem[]): void {
    if (items === this.#items) return;
    this.#items = items;
    untrack(() => {
      this.#applyItems();
    });
  }

  /** Gives the engine the items' keys (rows move with their keys, and
   *  duplicate keys are refused), picks the kept value again, and brings
   *  the rows already built up to date with their items. */
  #applyItems(): void {
    const items = this.#items;
    const keys = items.map((item) => item.id);
    this.#ownUpdate = true;
    try {
      this.rowKeys(keys);
      this.selectedKey(this.#value);
    } finally {
      this.#ownUpdate = false;
    }
    if (!this.#built.size) return;
    const places = new Map<RepeaterKey, number>(keys.map((key, i) => [key, i]));
    const changed = new Set<RepeaterKey>();
    for (const [key, built] of this.#built) {
      const index = places.get(key);
      if (index === undefined) continue;
      const item = items[index];
      const signature = itemSignature(item);
      if (signature === built.signature) continue;
      built.signature = signature;
      // A program's row shows what its item says, so it is asked for
      // again; the default row follows its item in place.
      if (this.#fillRow) changed.add(key);
      else if (built.row instanceof ItemRow) built.row.update(asItem(item, key));
    }
    this.refreshRows(changed);
  }

  #makeListRow(index: number, key: RepeaterKey): RepeaterRow {
    if (this.#fillRow) {
      const row = makeListViewRow();
      // A program that fills its rows with the default row (`defaultRow`,
      // Wren's items with no block) gets the default rows' face back.
      whenDefaultRow(row, () => {
        this.#defaultFace();
      });
      return row;
    }
    return new ItemRow(asItem(this.#itemAt(index, key), key));
  }

  /** A row coming into view: the program fills a ListViewRow, or the
   *  default row already shows its item. */
  #fill({ index, key, row }: RepeaterRowRequest): void {
    const item = this.#itemAt(index, key);
    const handler = this.#fillRow;
    let end: (() => void) | null = null;
    // Before the program fills it, so a row's own `rule` wins.
    if (this.#ruled && row instanceof ListViewRow) row.rule(true);
    if (handler && row instanceof ListViewRow) {
      // The program fills it in a reactive scope of its own, untracked: the
      // list's render must not come to depend on what the program reads.
      untrack(() => {
        ownerRoot((dispose) => {
          end = dispose;
          handler({ key, index, row });
        });
      });
    }
    widgetKernel(row).semantics({ role: "option" });
    this.#built.set(key, { row, signature: itemSignature(item), end });
  }

  /** A row leaving the view (or the list) goes, with the program's scope
   *  for it: the list disposes it, unless a listener took it back
   *  (`onRowReleased`: a script's rows, which it disposes when it is done). */
  #releaseListRow({ key, row }: RepeaterRowRequest, taken: boolean): void {
    const built = this.#built.get(key);
    if (built?.row === row) {
      this.#built.delete(key);
      built.end?.();
    }
    if (!taken && row.lifecycle !== "disposed") row.dispose();
  }

  // ── Selection ────────────────────────────────────────────────────────────

  /** Selects the row with key `id` (null for none). */
  value(id: ListKey | null): this {
    this.#value = id;
    this.selectedKey(id);
    return this;
  }

  /** The selected row's key, or null. */
  getValue(): ListKey | null {
    return this.#value;
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<ListKey | null>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /** The engine's pick changed: the user picked a row, or the picked row's
   *  key left the rows. */
  #picked(): void {
    const key = this.getSelectedKey();
    if (key === null) {
      // The list's own rows keep the value (it is picked again when its key
      // comes back); rows set by key alone (`rowKeys`) let it go.
      if (!this.#ownUpdate) this.#value = null;
      return;
    }
    this.#value = key;
    for (const fn of this.#keyChanges.values()) fn(key);
  }

  /** Whether a click or the arrow keys pick a row (on by default). A list of
   *  rows that are not choices — a settings list of checkbox rows — turns it
   *  off and keeps the hover wash. */
  picking(on: boolean): this {
    this.#picking = on;
    this.rowsSelectable(on);
    // Still one Tab stop with its focus ring, whether or not it picks.
    this.semantics({ role: "listbox", focusable: true })
      .focusStop()
      .paintState("focus", new Style().focusRing());
    this.#claimKeys();
    return this;
  }

  /** Whether a click or the arrow keys pick a row. */
  isPicking(): boolean {
    return this.#picking;
  }

  #claimKeys(): void {
    this.localKeys(
      !this.#picking ? [] : this.#activating ? [...LIST_VIEW_KEYS, "Enter"] : LIST_VIEW_KEYS,
    );
  }

  /** Picks a row when the button goes down on it, as desktop list boxes do.
   *  Draggable lists also pick on press so DragStart can read the row. */
  selectOnPress(value = true): this {
    this.#selectOnPress = value;
    return this;
  }

  /** Whether a row is picked when the button goes down on it (`selectOnPress`). */
  isSelectOnPress(): boolean {
    return this.#selectOnPress;
  }

  /**
   * Draws a hairline under every row (a row's own `rule` wins): rows that
   * are several lines tall read as separate items.
   *
   * @wren-design
   */
  ruled(value = true): this {
    if (this.#ruled === value) return this;
    this.#ruled = value;
    for (const { row } of this.#built.values())
      if (row instanceof ListViewRow) row.rule(value ? true : null);
    return this;
  }

  /** Whether every row draws a hairline under it (`ruled`). */
  isRuled(): boolean {
    return this.#ruled;
  }

  /** Shows the list's border (the default). Turn it off inside an already
   * framed pane or when using the list to lay out a transcript.
   *
   * @wren-design
   */
  bordered(value: boolean): this {
    return value ? this.border(foregroundColor(0.35)) : this.noBorder();
  }

  /** Whether the list draws its border. */
  isBordered(): boolean {
    return (this.state.paint.border?.width ?? 0) > 0;
  }

  /**
   * The user picked a row: its key.
   *
   * @wren-design
   */
  onChange(handler: (value: ListKey) => void): this {
    this.#keyChanges.add(handler);
    return this;
  }

  /**
   * The user double-clicked a row, or pressed Enter on the picked one: its key.
   *
   * @wren-design
   */
  onItemDoubleClick(handler: (value: ListKey) => void): this {
    if (!this.#activating) {
      this.#activating = true;
      this.#claimKeys();
    }
    return this.onItemActivate((index) => {
      handler(this.rowKeyAt(index));
    });
  }

  // ── Windowing ────────────────────────────────────────────────────────────

  /** Windows the rows: only the ones near the viewport exist. */
  override virtual(opts: ListVirtualOptions): this {
    this.#windowed = true;
    return super.virtual(opts);
  }
}
