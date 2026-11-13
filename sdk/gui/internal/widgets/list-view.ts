// Retained ListView widget: the one list of rows (toolkit consolidation PR
// 4; it replaced List, ListBox, SelectList, VirtualList and ListRow). It is
// the list engine (Repeater: rows kept by key, windowing, measuring, the
// pick, the keys, Enter and the double-click) with the ListViewItem row on
// top: items in, rows out (the default row, or a program's own row asked
// for on request), and the classic string-options face.

import { Style } from "../style.ts";
import { run } from "../../styled-text.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import {
  effect,
  root as ownerRoot,
  signal,
  untrack,
  type ReadSignal,
} from "../../../std/signal.ts";
import {
  EMPTY_STRING_LIST,
  addItem,
  insertItem,
  removeItemAt,
  replaceItems,
  selectIndex,
  selectItem,
  setItem,
  setSorted,
  type StringListState,
} from "../string-list.ts";
import type { WidgetNode } from "../../widget-kernel.ts";
import type { WidgetKind } from "../../../platform/renderer/types.ts";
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
import { type Widget, accentColor, foregroundColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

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

/** Above this many rows a list windows itself: only the rows near the
 *  view are built (below it every row is, laid out in flow). */
export const AUTO_VIRTUAL_ROWS = 400;

function labelRuns(label: string, marks: readonly number[]): { text: string; marked: boolean }[] {
  const set = new Set(marks);
  const runs: { text: string; marked: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const marked = set.has(i);
    const last = runs[runs.length - 1];
    if (last && last.marked === marked) last.text += label[i];
    else runs.push({ text: label[i]!, marked });
  }
  return runs;
}

/** The default row: a compact one-line row for a ListViewItem or a string. */
class ItemRow<K extends ListKey> extends ListViewRow {
  readonly #item = signal<ListViewItem<K>>({ id: "" as K, label: "" });
  readonly #label = rowLabel();
  #leading: WidgetNode | null = null;
  #detail: Text | null = null;
  #shortcut: Text | null = null;
  #muted = false;

  constructor(item: ListViewItem<K>) {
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
          this.#label.text(
            labelRuns(next.label, next.marks).map((part) =>
              part.marked ? run(part.text).bold().color(accentColor()) : part.text,
            ),
          );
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

  update(item: ListViewItem<K>): void {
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
        .flexNone()
        .nowrap();
      this.#label.grow();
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
      this.#label.grow();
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

/** An item's key: a ListViewItem's id, a string option's index. */
function keyOf<K extends ListKey>(item: unknown, index: number): K {
  return (isListItem(item) ? item.id : index) as K;
}

// A program's row shows what its item says, so a changed item asks for a
// new one. The item is compared by what it says, not by object: a Wren
// program's items cross as new objects every time it sets them.
const leadingIds = new WeakMap<WidgetNode, number>();
let nextLeading = 1;
function itemSignature(item: unknown): string {
  if (!isListItem(item)) return String(item);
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

function isListItem(value: unknown): value is ListViewItem {
  return typeof value === "object" && value !== null && "id" in value && "label" in value;
}

/** An item as the default row draws it (a string option is its label). */
function asItem<K extends ListKey>(item: unknown, key: RepeaterKey): ListViewItem<K> {
  return isListItem(item)
    ? (item as ListViewItem<K>)
    : { id: key as K, label: String(item ?? key) };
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
 * given, a glyph, a dim detail, a key hint and marked characters), a plain
 * string, or a row the program fills itself (`onRowNeeded`). One row is the `value`
 * (its key), moved by click or the arrow keys and reported by `onChange`;
 * `onItemDoubleClick` reports a double-click or Enter. It is a Repeater
 * with the ListViewItem row: rows are kept by key, and a long list windows
 * its rows (`virtual`, or by itself past `AUTO_VIRTUAL_ROWS` rows) and keeps
 * `scrollToIndex`, `visibleRange` and `restoreTop` for a transcript that
 * follows its tail. The string-options members (`options`, `addOption`,
 * `sorted`, `selectedIndex`, …) are the classic list-box face over string
 * items, whose keys are their indexes.
 *
 * @example
 * ```wren
 * import "gui/lists" for ListView
 * var fruit = ListView.new().options(["pear", "apple"]).sorted(true).addOption("fig")
 * fruit.selectedOption = "fig"
 * System.print(fruit.options) //> [apple, fig, pear]
 * System.print(fruit.selectedIndex) //> 1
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
 *   .onChange((id) => picked.set(id));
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
 * @wren-control icon=list-box size=120x90 min=30x24 rows=options,sorted,empty,bordered omit=direction,rowsSelectable,SelectionChange,ItemActivate event=Change
 * @wren-category Lists
 * @wren-container
 */
export class ListView<K extends ListKey = ListKey> extends Repeater {
  protected static override readonly widgetKind: WidgetKind = "list";
  // The items behind the rows: ListViewItems, or strings (the options face).
  #items: readonly unknown[] = [];
  /** The picked key, kept while its key is out of the rows (it is picked
   *  again when it comes back). */
  #value: K | null = null;
  #rowNeeded: ((request: ListViewRowRequest<K>) => void) | null = null;
  #selectOnPress = false;
  /** The list took the window's size for a program's rows. */
  #programFace = false;
  #picking = true;
  /** Someone hears the double-click, so Enter is the list's key too. */
  #activating = false;
  readonly #change: ((value: K) => void)[] = [];
  readonly #built = new Map<RepeaterKey, BuiltRow>();
  /** Set while the list changes its own rows: a pick whose key leaves
   *  them is kept, not let go. */
  #ownUpdate = false;
  /** Windowed because the program asked (`virtual`) or the list grew past
   *  AUTO_VIRTUAL_ROWS (it stays windowed). */
  #windowed = false;
  // The classic string-options face, when used.
  readonly #options = signal<StringListState>(EMPTY_STRING_LIST);
  #optionsWired = false;

  /** Makes a list of those items (ListViewItems; strings go in with `options`). */
  constructor(items: readonly ListViewItem<K>[] = []) {
    super();
    this.p(0).border(foregroundColor(0.35)).size(16).relative().rowsSelectable(true);
    this.#claimKeys();
    super.onRowNeeded((request) => this.#fill(request));
    this.onSelectionChange(() => this.#picked());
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
    this.#setItems(values.map((id, i) => ({ id: id as K, label: versions?.[i] ?? id })));
    return this;
  }

  /** The rows' items. */
  getRows(): readonly ListViewItem<K>[] {
    return this.#items as readonly ListViewItem<K>[];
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
  override onRowNeeded(handler: (request: ListViewRowRequest<K>) => void): this {
    this.#rowNeeded = handler;
    // The 16px list-box face is the default row's; a program's rows read
    // the size their window gives them, as the standalone rows they replaced did.
    this.size("inherit");
    this.#programFace = true;
    // Every row is built again, as the program's.
    this.refreshRows(new Set(this.#built.keys()));
    return this;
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

  /** The key of the item at `index`. */
  keyAt(index: number): K | null {
    const item = this.#items[index];
    return item === undefined ? null : keyOf<K>(item, index);
  }

  /** The index of the item with key `id`, or -1. */
  indexOfKey(id: K): number {
    return this.#items.findIndex((item, i) => keyOf<K>(item, i) === id);
  }

  /** The item at a row's place, when it is the row's (rows given by key
   *  alone, `rowKeys`, have none). */
  #itemAt(index: number, key: RepeaterKey): unknown {
    const item = this.#items[index];
    return item !== undefined && keyOf<K>(item, index) === key ? item : undefined;
  }

  /** The list-box face the default rows are drawn at, back after a
   *  program's rows took the window's size (`onRowNeeded`). */
  #defaultFace(): void {
    if (!this.#programFace) return;
    this.#programFace = false;
    this.size(16);
  }

  #setItems(items: readonly unknown[]): void {
    if (items === this.#items) return;
    this.#items = items;
    untrack(() => this.#applyItems());
  }

  /** Gives the engine the items' keys (rows move with their keys, and
   *  duplicate keys are refused), picks the kept value again, and brings
   *  the rows already built up to date with their items. */
  #applyItems(): void {
    const items = this.#items;
    const keys = items.map((item, i) => keyOf<K>(item, i));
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
      if (this.#rowNeeded) changed.add(key);
      else if (built.row instanceof ItemRow) built.row.update(asItem<K>(item, key));
    }
    this.refreshRows(changed);
  }

  protected override makeRow(index: number, key: RepeaterKey): RepeaterRow {
    if (this.#rowNeeded) {
      const row = makeListViewRow();
      // A program that fills its rows with the default row (`defaultRow`,
      // Wren's items with no block) gets the default rows' face back.
      whenDefaultRow(row, () => this.#defaultFace());
      return row;
    }
    return new ItemRow<K>(asItem<K>(this.#itemAt(index, key), key));
  }

  /** ListView's rows carry their own hover and selected looks. */
  protected override dressRow(_row: RepeaterRow, _picking: boolean): void {}

  /** A short list is laid out in flow, every row built (it hugs its rows);
   *  a long one, or one the program windows, is windowed. */
  protected override inFlowRows(count: number): boolean {
    if (count > AUTO_VIRTUAL_ROWS) this.#windowed = true;
    return !this.#windowed;
  }

  protected override pickOnPress(): boolean {
    return this.#selectOnPress || this.isDraggable();
  }

  /** A row coming into view: the program fills a ListViewRow, or the
   *  default row already shows its item. */
  #fill({ index, key, row }: RepeaterRowRequest): void {
    const item = this.#itemAt(index, key);
    const handler = this.#rowNeeded;
    let end: (() => void) | null = null;
    if (handler && row instanceof ListViewRow) {
      // The program fills it in a reactive scope of its own, untracked: the
      // list's render must not come to depend on what the program reads.
      untrack(() =>
        ownerRoot((dispose) => {
          end = dispose;
          handler({ key: key as K, index, row });
        }),
      );
    }
    widgetKernel(row).semantics({ role: "option" });
    this.#built.set(key, { row, signature: itemSignature(item), end });
  }

  /** A row leaving the view (or the list) goes, with the program's scope
   *  for it: the list disposes it, unless a listener took it back
   *  (`onRowReleased`: a script's rows, which it disposes when it is done). */
  protected override rowReleased({ key, row }: RepeaterRowRequest, taken: boolean): void {
    const built = this.#built.get(key);
    if (built?.row === row) {
      this.#built.delete(key);
      built.end?.();
    }
    if (!taken && row.lifecycle !== "disposed") row.dispose();
  }

  // ── Selection ────────────────────────────────────────────────────────────

  /** Selects the row with key `id` (null for none). */
  value(id: K | null): this {
    this.#value = id;
    this.selectedKey(id);
    return this;
  }

  /** The selected row's key, or null. */
  getValue(): K | null {
    return this.#value;
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<K | null>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /** The engine's pick changed: the user picked a row, or the picked row's
   *  key left the rows. */
  #picked(): void {
    const key = this.getSelectedKey() as K | null;
    if (key === null) {
      // The list's own rows keep the value (it is picked again when its key
      // comes back); rows set by key alone (`rowKeys`) let it go.
      if (!this.#ownUpdate) this.#value = null;
      return;
    }
    if (this.#optionsWired) {
      const index = typeof key === "number" ? key : Number(key);
      this.#options.set(
        selectIndex(this.#optionsNow(), Number.isNaN(index) ? null : index, "ListView.onChange"),
      );
    }
    this.#value = key;
    for (const fn of this.#change) fn(key);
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
   * The user picked a row: its key (an options list's index).
   *
   * @wren-design
   */
  onChange(handler: (value: K) => void): this {
    this.#change.push(handler);
    return this;
  }

  /**
   * The user double-clicked a row, or pressed Enter on the picked one: its key.
   *
   * @wren-design
   */
  onItemDoubleClick(handler: (value: K) => void): this {
    if (!this.#activating) {
      this.#activating = true;
      this.#claimKeys();
    }
    return this.onItemActivate((index) => handler(this.rowKeyAt(index) as K));
  }

  // ── The classic string-options face ──────────────────────────────────────

  /** The options face starts from the string rows the list already has. */
  #optionsNow(): StringListState {
    // Untracked: a setter inside an effect must not subscribe it to its own write.
    return untrack(() => this.#optionsState());
  }

  #optionsState(): StringListState {
    if (this.#optionsWired) return this.#options.get();
    const rows = this.#items;
    const strings = rows.every((item) => typeof item === "string");
    const seeded = strings
      ? replaceItems(EMPTY_STRING_LIST, rows as readonly string[], "ListView.options")
      : EMPTY_STRING_LIST;
    const current = this.#value;
    return typeof current === "number" && strings
      ? selectIndex(seeded, current, "ListView.options")
      : seeded;
  }

  #wireOptions(): void {
    if (this.#optionsWired) return;
    this.#options.set(this.#optionsNow());
    this.#optionsWired = true;
    this.own(
      effect(() => {
        const state = this.#options.get();
        untrack(() => {
          this.#setItems(state.items);
          this.value((state.selectedIndex ?? null) as K | null);
        });
      }),
    );
  }

  #applyOptions(next: StringListState): this {
    this.#wireOptions();
    this.#options.set(next);
    return this;
  }

  /**
   * Replaces the options (the selection is cleared).
   *
   * @wren-design row=list
   */
  options(options: string[]): this {
    return this.#applyOptions(replaceItems(this.#optionsNow(), options, "ListView.options"));
  }

  /** The options, in the order shown. */
  getOptions(): string[] {
    return [...this.#optionsNow().items];
  }

  /** How many options there are. */
  getOptionCount(): number {
    return this.#optionsNow().items.length;
  }

  /** The option at an index. */
  getOption(index: number): string {
    const items = this.#optionsNow().items;
    if (!Number.isInteger(index) || index < 0 || index >= items.length)
      throw new RangeError(`ListView.getOption: no option at ${index}.`);
    return items[index]!;
  }

  /** The index of an option, or -1. */
  indexOfOption(option: string): number {
    return this.#optionsNow().items.indexOf(option);
  }

  /** Adds an option at the end (in order, when sorted). */
  addOption(option: string): this {
    return this.#applyOptions(addItem(this.#optionsNow(), option, "ListView.addOption"));
  }

  /** Adds an option at an index. */
  insertOption(index: number, option: string): this {
    return this.#applyOptions(
      insertItem(this.#optionsNow(), index, option, "ListView.insertOption"),
    );
  }

  /** Changes the option at an index. */
  setOption(index: number, option: string): this {
    return this.#applyOptions(setItem(this.#optionsNow(), index, option, "ListView.setOption"));
  }

  /** Removes the option at an index. */
  removeOptionAt(index: number): this {
    return this.#applyOptions(removeItemAt(this.#optionsNow(), index, "ListView.removeOptionAt"));
  }

  /** Removes every option. */
  clearOptions(): this {
    return this.#applyOptions(replaceItems(this.#optionsNow(), [], "ListView.clearOptions"));
  }

  /**
   * Shows the options in alphabetical order.
   *
   * @wren-design
   */
  sorted(value = true): this {
    return this.#applyOptions(setSorted(this.#optionsNow(), value));
  }

  /** Whether the options are shown sorted. */
  isSorted(): boolean {
    return this.#optionsNow().sorted;
  }

  /** Selects the option at an index (null for none). */
  override selectedIndex(index: number | null): this {
    return this.#applyOptions(selectIndex(this.#optionsNow(), index, "ListView.selectedIndex"));
  }

  /** Selects an option by its text (null for none). */
  selectedOption(option: string | null): this {
    return this.#applyOptions(selectItem(this.#optionsNow(), option, "ListView.selectedOption"));
  }

  /** The selected option's text, or null. */
  getSelectedOption(): string | null {
    const state = this.#optionsNow();
    return state.selectedIndex === null ? null : (state.items[state.selectedIndex] ?? null);
  }

  // ── Windowing ────────────────────────────────────────────────────────────

  /** Windows the rows: only the ones near the viewport exist. */
  override virtual(opts: ListVirtualOptions): this {
    this.#windowed = true;
    return super.virtual(opts);
  }
}
