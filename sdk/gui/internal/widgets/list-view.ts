// Retained ListView widget: the one list of rows (toolkit consolidation PR
// 4; it replaced List, ListBox, SelectList, VirtualList and ListRow). Items in,
// rows out (the default row, or a program's own row asked for on request),
// one selected row, keyboard navigation, and virtualization for long lists.

import { Style } from "../style.ts";
import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
} from "../list-navigation.ts";
import {
  computed,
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
import { KeyedChildren, WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { ListViewRow, makeListViewRow } from "./list-view-row.ts";
import { EmptyNote } from "./empty-note.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, foregroundColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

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

/** How a long list is windowed. */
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

/** Above this many rows a list of default rows windows itself. */
export const AUTO_VIRTUAL_ROWS = 400;
const AUTO_ESTIMATE = 24;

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
class ItemRow<K extends ListKey> extends Widget {
  readonly #item = signal<ListViewItem<K>>({ id: "" as K, label: "" });
  readonly #label = new Text().style("inline").ellipsis().minW(0);
  #leading: WidgetNode | null = null;
  #detail: Text | null = null;
  #shortcut: Text | null = null;
  #runs = false;
  #muted = false;

  constructor(item: ListViewItem<K>) {
    super("box");
    this.#item.set(item);
    this.flexRow()
      .flexNone()
      .gap(6)
      .padX(10)
      .padY(3)
      .cursor("pointer")
      .paintForeground(foregroundColor(0.85))
      .ellipsis()
      .hover(new Style().background(accentColor(0.1)))
      .selectedStyle(new Style().background(accentColor(0.28)).foreground(foregroundColor()))
      .child(this.#label);
    this.own(
      effect(() => {
        const next = this.#item.get();
        if (next.marks?.length) {
          this.#runs = true;
          this.#label.text("");
          this.#label.replaceChildren(
            labelRuns(next.label, next.marks).map((run) =>
              run.marked
                ? new Text(run.text).style("inline").weight("bold").foreground(accentColor())
                : new Text(run.text).style("inline"),
            ),
          );
        } else {
          if (this.#runs) this.#label.replaceChildren([]);
          this.#runs = false;
          this.#label.text(next.label);
        }
        this.#replaceDetail(next.detail ?? null);
        this.#replaceShortcut(next.shortcut ?? null);
        // Rows that never dim never carry an opacity at all.
        if (next.muted || this.#muted) this.opacity(next.muted ? 0.45 : 1);
        this.#muted = !!next.muted;
        this.#replaceLeading(next.leading ?? null);
      }),
    );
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

const EMPTY_ROW = Symbol("list-view-empty");

type ListRowEntry = { item: unknown; index: number } | { empty: true; label: string };

/** A built row: its node, how it follows a changed item, its scope's end. */
type BuiltRow = {
  node: WidgetNode;
  update: (next: unknown) => void;
  dispose: () => void;
};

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

/**
 * A list of rows, one per item: a `ListViewItem` (an id, a label and, when
 * given, a glyph, a dim detail, a key hint and marked characters), a plain
 * string, or a row the program fills itself (`onRowNeeded`). One row is the `value`
 * (its key), moved by click or the arrow keys and reported by `onChange`;
 * `onItemDoubleClick` reports a double-click. A long list windows its rows
 * (`virtual`, or by itself past `AUTO_VIRTUAL_ROWS` rows) and keeps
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
 * @wren-control icon=list-box size=120x90 min=30x24 rows=options,sorted,empty event=Change
 * @wren-category Lists
 */
export class ListView<K extends ListKey = ListKey> extends Widget {
  // The items behind the rows: ListViewItems, or strings (the options face).
  readonly #items = signal<readonly unknown[]>([]);
  readonly #value = signal<K | null>(null);
  readonly #emptyText = signal("");
  #rowNeeded: ((request: ListViewRowRequest<K>) => void) | null = null;
  #selectOnPress = false;
  #picking = true;
  readonly #change: ((id: K) => void)[] = [];
  readonly #doubleClick: ((id: K) => void)[] = [];
  readonly #nodes = new Map<K, WidgetNode>();
  #keyed = new KeyedChildren<ListRowEntry, K | string | typeof EMPTY_ROW>();
  // The classic string-options face, when used.
  readonly #options = signal<StringListState>(EMPTY_STRING_LIST);
  #optionsWired = false;
  // Windowing.
  #virtual: Required<ListVirtualOptions> | null = null;
  #auto = false;
  readonly #spacer = new Box().relative().wFull().flexNone();
  #scrollTop = 0;
  #viewportHeight = 0;
  #viewportWidth = 0;
  #contentHeight = 0;
  readonly #heightHandlers: ((height: number) => void)[] = [];
  #range: IndexRange = { start: 0, end: 0 };
  readonly #heights = new Map<K, number>();
  #offsets: number[] = [0];
  #resizeTimer: ReturnType<typeof setTimeout> | undefined;
  #pinnedIndex: number | null = null;
  readonly #emptyNote: EmptyNote;
  #rendering = false;
  #cancelReveal: (() => void) | null = null;

  /** Makes a list of those items (ListViewItems; strings go in with `options`). */
  constructor(items: readonly ListViewItem<K>[] = []) {
    super("list");
    this.#items.set(items);
    this.own(() => this.#cancelReveal?.());
    this.p(0)
      .size(16)
      .flexCol()
      .scrollY()
      .relative()
      .semantics({ role: "listbox", focusable: true })
      .focusStop()
      .focusStyle(new Style().outline(accentColor(0.55), 1, -1, "solid"))
      .onKeyEvent((event) => {
        if (event.kind !== "down" || event.composing) return;
        const key = listNavigationKey(event);
        if (!key || !this.#picking) return;
        const values = this.#items.get();
        const current = this.#value.get();
        const index = values.findIndex((item, i) => keyOf<K>(item, i) === current);
        const page =
          key === "PageUp" || key === "PageDown"
            ? listPageSize(
                listViewportHeight(this),
                this.#isVirtual()
                  ? this.#virtual!.estimateSize
                  : (this.childNodes[0]?.measure().height ?? 0),
              )
            : 1;
        const next = listNavigationIndex(key, index, values.length, page);
        const item = values[next];
        if (item === undefined) return { type: "consume" };
        if (next !== index) this.#pick(keyOf<K>(item, next));
        this.#reveal(next);
        return { type: "consume" };
      })
      .onScrollEvent((event) => {
        if (event.id !== this.id || !this.#isVirtual()) return;
        if (event.top !== this.#scrollTop) this.#pinnedIndex = null;
        this.#scrollTop = Math.max(0, event.top);
        this.#renderWindow();
      })
      .onResize((event) => {
        if (event.id !== this.id) return;
        if (this.#virtual?.measureRows && event.width !== this.#viewportWidth) {
          const anchor = this.#viewportWidth > 0 ? this.#indexAt(this.#scrollTop) : 0;
          this.#viewportWidth = event.width;
          this.#heights.clear();
          this.#rebuildOffsets();
          if (anchor > 0) {
            this.#pinnedIndex = anchor;
            this.#scrollTop = this.#offset(anchor);
            this.scrollTo(0, this.#scrollTop);
          }
        }
        this.#viewportHeight = Math.max(0, event.height);
        if (!this.#isVirtual()) return;
        this.#clampScroll(this.#pinnedIndex !== null);
        this.#renderWindow();
      });
    this.#emptyNote = new EmptyNote(
      () => this.#items.get().length === 0,
      (note) => this.child(note),
    );
    this.own(() => {
      clearTimeout(this.#resizeTimer);
      this.#keyed.dispose();
    });
    this.own(effect(() => this.#render()));
    this.own(
      effect(() => {
        const current = this.#value.get();
        for (const [key, node] of this.#nodes)
          widgetKernel(node).semantics({ selected: key === current });
      }),
    );
  }

  // ── Items ────────────────────────────────────────────────────────────────

  /** Replaces the rows: items the default row draws. */
  rows(value: readonly ListViewItem<K>[]): this {
    this.#items.set(value);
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
    this.#items.set(values.map((id, i) => ({ id: id as K, label: versions?.[i] ?? id })));
    return this;
  }

  /** Publishes keys and version strings as one byte string for a Wren list
   *  with thousands of rows. Each pair is two UTF-8 byte-length-prefixed
   *  strings: `<key length>:<key><version length>:<version>`. The framing
   *  admits any string, including newlines and separators. Wren can join
   *  these frames and send them over its binary binding without stringifying
   *  a large List as JSON. This is a stop-gap until the Wren binding layer
   *  can marshal large string lists cheaply; prefer `keys` for smaller lists.
   *
   * @example
   * ```wren
   * import "gui/lists" for ListView
   * var keys = ["a", "b"]
   * var list = ListView.new()
   * var frames = []
   * for (key in keys) frames.add("%(key.bytes.count):%(key)0:")
   * list.keysPacked(frames.join(""))
   * ``` */
  keysPacked(data: Uint8Array): this {
    // Decode the payload once. The frame lengths count UTF-8 bytes, so walk
    // code points while consuming each part rather than decoding each slice.
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const values: string[] = [];
    const versions: string[] = [];
    let at = 0;
    const part = (): string => {
      let length = 0;
      const start = at;
      while (at < decoded.length && decoded.charCodeAt(at) !== 58) {
        const digit = decoded.charCodeAt(at++) - 48;
        if (digit < 0 || digit > 9) throw new Error("ListView.keysPacked: bad length");
        length = length * 10 + digit;
        if (!Number.isSafeInteger(length)) throw new Error("ListView.keysPacked: bad length");
      }
      if (at === decoded.length || at === start) throw new Error("ListView.keysPacked: bad length");
      at++;
      const content = at;
      let bytes = 0;
      while (bytes < length && at < decoded.length) {
        const point = decoded.codePointAt(at)!;
        bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
        at += point > 0xffff ? 2 : 1;
      }
      if (bytes !== length) throw new Error("ListView.keysPacked: bad length");
      return decoded.slice(content, at);
    };
    while (at < decoded.length) {
      values.push(part());
      versions.push(part());
    }
    return this.keys(values, versions);
  }

  /** The rows' items. */
  getRows(): readonly ListViewItem<K>[] {
    return this.#items.get() as readonly ListViewItem<K>[];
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
   */
  onRowNeeded(handler: (request: ListViewRowRequest<K>) => void): this {
    this.#rowNeeded = handler;
    // The 16px list-box face is the default row's; a program's rows read
    // the size their window gives them, as the standalone rows they replaced did.
    this.size("inherit");
    this.#rebuild();
    return this;
  }

  /** Every row is built again (a new row handler). The draw
   *  is untracked: a program building the list inside an effect must not
   *  make that effect depend on the list's own signals (an Installer page
   *  built that way re-ran forever once the items landed). */
  #rebuild(): void {
    this.#keyed.dispose();
    this.#keyed = new KeyedChildren<ListRowEntry, K | string | typeof EMPTY_ROW>();
    this.#nodes.clear();
    untrack(() => this.#render());
  }

  /** The key of the item at `index`. */
  keyAt(index: number): K | null {
    const item = this.#items.get()[index];
    return item === undefined ? null : keyOf<K>(item, index);
  }

  /** The index of the item with key `id`, or -1. */
  indexOfKey(id: K): number {
    return this.#items.get().findIndex((item, i) => keyOf<K>(item, i) === id);
  }

  // ── Selection ────────────────────────────────────────────────────────────

  /** Selects the row with key `id` (null for none). */
  value(id: K | null): this {
    this.#value.set(id);
    return this;
  }

  /** The selected row's key, or null. */
  getValue(): K | null {
    return this.#value.get();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<K | null>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /** Whether a click or the arrow keys pick a row (on by default). A list of
   *  rows that are not choices — a settings list of checkbox rows — turns it
   *  off and keeps the hover wash. */
  picking(on: boolean): this {
    this.#picking = on;
    return this;
  }

  /** Picks a row when the button goes down on it, as desktop list boxes do,
   *  so a press that goes on to drag has already picked its row. */
  selectOnPress(value = true): this {
    this.#selectOnPress = value;
    return this;
  }

  /**
   * The user picked a row: its key (an options list's index).
   *
   * @wren-design
   */
  onChange(handler: (id: K) => void): this {
    this.#change.push(handler);
    return this;
  }

  /**
   * The user double-clicked a row: its key.
   *
   * @wren-design
   */
  onItemDoubleClick(handler: (id: K) => void): this {
    this.#doubleClick.push(handler);
    return this;
  }

  /**
   * The text shown when there are no items.
   *
   * @wren-design
   */
  empty(text: string): this {
    this.#emptyText.set(text);
    this.#emptyNote.set(text);
    return this;
  }

  /** The text shown when there are no items. */
  getEmpty(): string {
    return this.#emptyText.get();
  }

  /** `empty()` that follows a signal. */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  #pick(id: K): void {
    if (this.#optionsWired) {
      const index = typeof id === "number" ? id : Number(id);
      this.#options.set(
        selectIndex(this.#optionsNow(), Number.isNaN(index) ? null : index, "ListView.onChange"),
      );
    }
    this.#value.set(id);
    for (const fn of this.#change) fn(id);
  }

  // ── The classic string-options face ──────────────────────────────────────

  /** The options face starts from the string rows the list already has. */
  #optionsNow(): StringListState {
    // Untracked: a setter inside an effect must not subscribe it to its own write.
    return untrack(() => this.#optionsState());
  }

  #optionsState(): StringListState {
    if (this.#optionsWired) return this.#options.get();
    const rows = this.#items.get();
    const strings = rows.every((item) => typeof item === "string");
    const seeded = strings
      ? replaceItems(EMPTY_STRING_LIST, rows as readonly string[], "ListView.options")
      : EMPTY_STRING_LIST;
    const current = this.#value.get();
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
        this.#items.set(state.items);
        this.#value.set((state.selectedIndex ?? null) as K | null);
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
  selectedIndex(index: number | null): this {
    return this.#applyOptions(selectIndex(this.#optionsNow(), index, "ListView.selectedIndex"));
  }

  /** The selected option's index, or null. */
  getSelectedIndex(): number | null {
    return this.#optionsNow().selectedIndex;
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
  virtual(opts: ListVirtualOptions): this {
    this.#virtual = {
      estimateSize: Math.max(1, opts.estimateSize),
      overscan: Math.max(0, Math.floor(opts.overscan ?? 8)),
      measureRows: opts.measureRows ?? false,
    };
    this.#auto = false;
    untrack(() => this.#render());
    return this;
  }

  #isVirtual(): boolean {
    return this.#virtual !== null;
  }

  /** Scrolls the row at `index` into view on the owning clock, so a run of
   *  key repeats scrolls once; dropped when the list unmounts first. */
  #reveal(index: number): void {
    const environment = this.environment;
    // A list with no owning environment yet (a panel built before mount)
    // reveals at once; there is no clock to wait for.
    if (!environment) {
      if (this.#isVirtual()) this.scrollToIndex(index);
      else this.childNodes[index]?.scrollIntoView();
      return;
    }
    this.#cancelReveal?.();
    this.#cancelReveal = environment.services.scheduler.microtask(() => {
      this.#cancelReveal = null;
      if (this.environment !== environment || this.lifecycle !== "mounted") return;
      if (this.#isVirtual()) this.scrollToIndex(index);
      else this.childNodes[index]?.scrollIntoView();
    });
  }

  /** Scrolls so the row at `index` is at the top; true when it moved. */
  scrollToIndex(index: number): boolean {
    const count = this.#items.get().length;
    if (!count) return false;
    const target = Math.max(0, Math.min(count - 1, Math.floor(index)));
    if (!this.#isVirtual()) {
      this.childNodes[target]?.scrollIntoView();
      return true;
    }
    this.#pinnedIndex = null;
    this.#scrollTop = Math.min(
      this.#offset(target),
      Math.max(0, this.#offset(count) - this.#viewportHeight),
    );
    this.#renderWindow();
    const result = this.invokeRenderer({
      type: "scroll-to",
      id: this.id,
      left: 0,
      top: this.#scrollTop,
    });
    return result.type === "scrolled" && result.moved;
  }

  /** Puts the row at `index` under the top edge again, with the heights the
   *  rows had, after the list was rebuilt (a transcript that keeps its place). */
  restoreTop(index: number, heights: readonly number[]): void {
    const items = this.#items.get();
    if (!items.length || !this.#isVirtual()) return;
    if (this.#virtual!.measureRows) {
      for (let i = 0; i < items.length; i++) {
        const height = heights[i] ?? 0;
        if (height > 0) this.#heights.set(keyOf<K>(items[i]!, i), height);
      }
      this.#rebuildOffsets();
    }
    this.scrollToIndex(index);
    this.#pinnedIndex = Math.max(0, Math.min(items.length - 1, Math.floor(index)));
  }

  /** Reports the rows' total height when it changes (a windowed list). */
  onContentHeightChange(handler: (height: number) => void): this {
    this.#heightHandlers.push(handler);
    return this;
  }

  /** The rows that exist now (a windowed list; every row otherwise). */
  visibleRange(): IndexRange {
    return this.#isVirtual() ? { ...this.#range } : { start: 0, end: this.#items.get().length };
  }

  override scrollTo(left: number, top: number): this {
    if (this.#isVirtual()) {
      const next = Math.max(0, top);
      if (next !== this.#scrollTop) {
        this.#scrollTop = next;
        this.#renderWindow();
      }
      return super.scrollTo(left, this.#scrollTop);
    }
    return super.scrollTo(left, top);
  }

  #rebuildOffsets(): void {
    const items = this.#items.get();
    const estimate = this.#virtual?.estimateSize ?? AUTO_ESTIMATE;
    this.#offsets = [0];
    for (let i = 0; i < items.length; i++) {
      const height = this.#heights.get(keyOf<K>(items[i]!, i)) ?? estimate;
      this.#offsets.push(this.#offsets[i]! + height);
    }
  }

  #offset(index: number): number {
    const estimate = this.#virtual?.estimateSize ?? AUTO_ESTIMATE;
    return this.#virtual?.measureRows ? (this.#offsets[index] ?? 0) : index * estimate;
  }

  #indexAt(offset: number): number {
    const estimate = this.#virtual?.estimateSize ?? AUTO_ESTIMATE;
    if (!this.#virtual?.measureRows) return Math.floor(offset / estimate);
    let low = 0;
    let high = this.#items.get().length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.#offset(mid + 1) <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  #clampScroll(keepAnchor = false): void {
    const next = Math.min(
      this.#scrollTop,
      Math.max(0, this.#offset(this.#items.get().length) - this.#viewportHeight),
    );
    if (next === this.#scrollTop) return;
    this.#scrollTop = next;
    if (!keepAnchor) this.#pinnedIndex = null;
    if (this.lifecycle === "mounted") this.scrollTo(0, this.#scrollTop);
  }

  // ── Rendering ────────────────────────────────────────────────────────────

  /** A row for `item`: a ListViewRow the program fills, or the default
   *  label row. Wired for picking and double-clicks. */
  #buildRow(item: unknown, index: number, key: K): BuiltRow {
    const pick = () => this.#pick(key);
    const current = this.#value;
    const selected = computed(() => current.get() === key);
    let node: WidgetNode;
    let update: (next: unknown) => void = () => {};
    let dispose = () => {};
    const handler = this.#rowNeeded;
    if (handler) {
      const row = makeListViewRow();
      // The program fills it in a reactive scope of its own, untracked: the
      // list's render must not come to depend on what the program reads.
      untrack(() =>
        ownerRoot((end) => {
          dispose = end;
          handler({ key, index, row });
        }),
      );
      node = row;
    } else {
      const row = new ItemRow<K>(
        isListItem(item) ? (item as ListViewItem<K>) : { id: key, label: String(item) },
      );
      node = row;
      update = (next) =>
        row.update(isListItem(next) ? (next as ListViewItem<K>) : { id: key, label: String(next) });
    }
    const widget = node as Widget;
    widgetKernel(widget).semantics({ role: "option", selected: selected.get() });
    // A list that is not picking leaves the row's selected look to the program.
    if (this.#picking) widget.bindSelected(selected);
    widget
      .onClick((sample) => {
        if (this.#picking && !this.#selectOnPress) pick();
        if (sample.clickCount > 1) for (const fn of this.#doubleClick) fn(key);
      })
      .onPointer((sample) => {
        if (
          this.#picking &&
          this.#selectOnPress &&
          sample.phase === "down" &&
          sample.primary &&
          sample.button === 0
        )
          pick();
      });
    return { node, update, dispose: () => dispose() };
  }

  /** What the keyed rows are told apart by: the key, and for a program's
   *  row what its item says (a changed item is a new row). */
  #rowKey(item: unknown, index: number): K | string {
    const key = keyOf<K>(item, index);
    return this.#rowNeeded ? `${String(key)}\u0000${itemSignature(item)}` : key;
  }

  #render(): void {
    const items = this.#items.get();
    // A long list of the default rows windows itself: their height is known.
    // A program's rows are not (a two-line post), so such a list windows
    // only when the program asks (`virtual`, with `measureRows`).
    if (!this.#virtual && !this.#rowNeeded && items.length > AUTO_VIRTUAL_ROWS && !this.#auto) {
      this.#auto = true;
      this.#virtual = { estimateSize: AUTO_ESTIMATE, overscan: 8, measureRows: false };
    }
    if (this.#isVirtual()) {
      if (this.#spacer.parent !== this)
        this.replaceChildren([this.#spacer, ...this.#emptyNote.children]);
      if (this.#virtual!.measureRows) {
        const present = new Set(items.map((item, i) => keyOf<K>(item, i)));
        for (const key of this.#heights.keys()) if (!present.has(key)) this.#heights.delete(key);
        this.#rebuildOffsets();
      }
      this.#clampScroll();
      this.#renderWindow();
      return;
    }
    const rows: ListRowEntry[] = items.map((item, index) => ({ item, index }));
    this.replaceChildren([
      ...this.#keyed.reconcile(
        rows,
        (row) => ("empty" in row ? EMPTY_ROW : this.#rowKey(row.item, row.index)),
        (row) => {
          if ("empty" in row) {
            const placeholder = new Box()
              .italic()
              .foreground(foregroundColor(0.5))
              .padX(10)
              .padY(3)
              .align("center")
              .text(row.label);
            return {
              node: placeholder,
              update: (next: ListRowEntry) => {
                if ("empty" in next) placeholder.text(next.label);
              },
            };
          }
          const key = keyOf<K>(row.item, row.index);
          let built!: BuiltRow;
          let disposeScope!: () => void;
          ownerRoot((dispose) => {
            disposeScope = dispose;
            built = this.#buildRow(row.item, row.index, key);
          });
          this.#nodes.set(key, built.node);
          return {
            node: built.node,
            update: (next: ListRowEntry) => {
              if (!("empty" in next)) built.update(next.item);
            },
            dispose: () => {
              if (this.#nodes.get(key) === built.node) this.#nodes.delete(key);
              built.dispose();
              disposeScope();
            },
          };
        },
      ),
      ...this.#emptyNote.children,
    ]);
  }

  #renderWindow(): void {
    if (this.#rendering) return;
    this.#rendering = true;
    try {
      const items = this.#items.get();
      const total = this.#offset(items.length);
      this.#spacer.h(total);
      if (this.#contentHeight !== total) {
        this.#contentHeight = total;
        for (const handler of this.#heightHandlers) handler(total);
      }
      const estimate = this.#virtual!.estimateSize;
      const first = this.#indexAt(this.#scrollTop);
      const visible = this.#virtual!.measureRows
        ? Math.max(1, this.#indexAt(this.#scrollTop + this.#viewportHeight) - first + 1)
        : // A dozen rows until the viewport has been measured.
          Math.max(1, Math.ceil((this.#viewportHeight || estimate * 12) / estimate));
      const start = Math.max(0, first - this.#virtual!.overscan);
      const end = Math.min(items.length, first + visible + this.#virtual!.overscan);
      this.#range = { start, end };
      const window: ListRowEntry[] = items.slice(start, end).map((item, offset) => ({
        item,
        index: start + offset,
      }));
      this.#spacer.replaceChildren(
        this.#keyed.reconcile(
          window,
          (entry) => ("empty" in entry ? EMPTY_ROW : this.#rowKey(entry.item, entry.index)),
          (entry) => {
            if ("empty" in entry) throw new Error("a windowed list has no empty row");
            const key = keyOf<K>(entry.item, entry.index);
            let frame!: Box;
            let built!: BuiltRow;
            let disposeScope!: () => void;
            ownerRoot((dispose) => {
              disposeScope = dispose;
              frame = new Box().absolute().left(0).right(0).top(this.#offset(entry.index));
              widgetKernel(frame).layout({
                height: this.#virtual!.measureRows
                  ? undefined
                  : { unit: "px", value: this.#virtual!.estimateSize },
              });
              built = this.#buildRow(entry.item, entry.index, key);
              frame.child(built.node);
              this.#nodes.set(key, built.node);
            });
            if (this.#virtual!.measureRows)
              frame.onResize(({ id, height }) => {
                if (id !== frame.id) return;
                if (height <= 0 || this.#heights.get(key) === height) return;
                this.#heights.set(key, height);
                if (this.#resizeTimer !== undefined) return;
                this.#resizeTimer = setTimeout(() => {
                  this.#resizeTimer = undefined;
                  this.#rebuildOffsets();
                  if (this.#pinnedIndex !== null) {
                    const top = this.#offset(this.#pinnedIndex);
                    if (top !== this.#scrollTop) {
                      this.#scrollTop = top;
                      this.scrollTo(0, top);
                    }
                  }
                  this.#clampScroll();
                  this.#renderWindow();
                }, 0);
              });
            return {
              node: frame,
              update: (next: ListRowEntry) => {
                if ("empty" in next) return;
                frame.top(this.#offset(next.index));
                built.update(next.item);
              },
              dispose: () => {
                if (this.#nodes.get(key) === built.node) this.#nodes.delete(key);
                built.dispose();
                disposeScope();
              },
            };
          },
        ),
      );
    } finally {
      this.#rendering = false;
    }
  }
}
