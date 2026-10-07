// Retained SelectList widget (#950).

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
  type ReadSignal,
} from "../../../std/signal.ts";
import { KeyedChildren, WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Text } from "./text.ts";
import { Widget, accentColor, foregroundColor } from "./widget.ts";

/** One row of a SelectList: its id, its label, and what else it shows. */
export interface SelectListItem<T extends string | number = string | number> {
  /** The row's id: what `value` and `onChange` name it by. */
  readonly id: T;
  /** The row's text. */
  readonly label: string;
  /** A widget before the label (an icon). */
  readonly leading?: WidgetNode;
  /** Draw the row dimmed — still selectable (the History panel's undone
   *  steps, which a click redoes). */
  readonly muted?: boolean;
  /** Dim text after the label (a quick-open row's class and file). */
  readonly detail?: string;
  /** A key hint at the row's right end, after the detail (a command
   *  palette's "Ctrl+Shift+F8"). */
  readonly shortcut?: string;
  /** Indexes of the label's characters to mark (what a filter matched). */
  readonly marks?: readonly number[];
}

/** The label split into runs of marked and unmarked characters. */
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

class SelectListRow<T extends string | number> extends Box {
  readonly #item: ReturnType<typeof signal<SelectListItem<T>>>;
  readonly #label = new Text().style("inline").ellipsis().minW(0);
  #leading: WidgetNode | null = null;
  #detail: Text | null = null;
  #shortcut: Text | null = null;
  #runs = false;
  #muted = false;

  constructor(
    item: SelectListItem<T>,
    current: ReadSignal<T | null>,
    onChange: (id: T) => void,
    onDblClick: (id: T) => void,
    selectOnPress: () => boolean,
  ) {
    super();
    this.#item = signal(item);
    const selected = computed(() => current.get() === this.#item.get().id);
    this.flexRow()
      .gap(6)
      .padX(10)
      .padY(3)
      .cursor("pointer")
      .paintForeground(foregroundColor(0.85))
      .ellipsis()
      .hover(new Style().background(accentColor(0.1)))
      .bindSelected(selected)
      .selectedStyle(new Style().background(accentColor(0.28)).foreground(foregroundColor()))
      .semantics({ role: "option", selected: selected.get() })
      .child(this.#label)
      .onClick((sample) => {
        const id = this.#item.get().id;
        if (!selectOnPress()) onChange(id);
        if (sample.clickCount > 1) onDblClick(id);
      });
    this.onPointer((sample) => {
      if (selectOnPress() && sample.phase === "down" && sample.primary && sample.button === 0)
        onChange(this.#item.get().id);
    });
    this.own(effect(() => this.semantics({ selected: selected.get() })));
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

  update(item: SelectListItem<T>): void {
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
      // The label takes the room between; the detail sits at the right,
      // before a key hint.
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

const EMPTY_ROW = Symbol("select-list-empty");

/**
 * A scrolling single-select list with keyed rows: a row kept by identity
 * keeps its widget. One Tab stop: a click focuses the list, and Up/Down/
 * Home/End/PageUp/PageDown move the selection through `onChange`, as a click
 * does. The list shows `value` as selected; it never changes it itself, so
 * the caller writes the pick back.
 *
 * @example
 * ```wren
 * import "gui/lists" for SelectList
 * var list = SelectList.new([{"id": "a", "label": "Apple"}, {"id": "b", "label": "Banana"}])
 * list.onChange {|e| list.value = e.id }
 * list.value = "b"
 * System.print(list.value) //> b
 * ```
 *
 * @wren-control icon=list-box-sharp size=140x100 min=30x24 event=Change
 * @wren-category Lists
 */
export class SelectList<T extends string | number = string | number> extends Widget {
  readonly #items = signal<readonly SelectListItem<T>[]>([]);
  readonly #value = signal<T | null>(null);
  readonly #empty = signal("(no items)");
  #selectOnPress = false;
  readonly #change: ((id: T) => void)[] = [];
  readonly #doubleClick: ((id: T) => void)[] = [];

  /** Makes a list of those rows. */
  constructor(initial: readonly SelectListItem<T>[] = []) {
    super("list");
    this.#items.set(initial);
    const current = this.#value;
    const onChange = (id: T) => {
      for (const fn of this.#change) fn(id);
    };
    const onDblClick = (id: T) => {
      for (const fn of this.#doubleClick) fn(id);
    };
    const selectOnPress = () => this.#selectOnPress;
    // One Tab stop for the whole list (roving selection): rows stay
    // unfocusable, a click on a row focuses the list, and while it holds focus
    // the navigation keys move the selection through the same onChange a
    // click reports.
    this.p(0)
      .size(16)
      .semantics({ role: "listbox", focusable: true })
      .focusStop()
      .focusStyle(new Style().outline(accentColor(0.55), 1, -1, "dashed"))
      .onKeyEvent((event) => {
        if (event.kind !== "down" || event.composing) return;
        const key = listNavigationKey(event);
        if (!key) return;
        const values = this.#items.get();
        const index = values.findIndex((item) => item.id === current.get());
        const page =
          key === "PageUp" || key === "PageDown"
            ? listPageSize(listViewportHeight(this), this.childNodes[0]?.measure().height ?? 0)
            : 1;
        const next = listNavigationIndex(key, index, values.length, page);
        const item = values[next];
        if (!item) return { type: "consume" };
        if (next !== index) onChange(item.id);
        // Rows follow `items` order one-to-one (the empty placeholder only
        // exists when there are no items), so the model index names the row.
        this.childNodes[next]?.scrollIntoView();
        return { type: "consume" };
      });

    type Row = SelectListItem<T> | { readonly empty: true; readonly label: string };
    const rows = computed<readonly Row[]>(() => {
      const values = this.#items.get();
      return values.length ? values : [{ empty: true as const, label: this.#empty.get() }];
    });
    const keyed = new KeyedChildren<Row, T | typeof EMPTY_ROW>();
    this.own(() => keyed.dispose());
    this.own(
      effect(() => {
        this.replaceChildren(
          keyed.reconcile(
            rows.get(),
            (item) => ("empty" in item ? EMPTY_ROW : item.id),
            (item) => {
              if ("empty" in item) {
                const placeholder = new Box()
                  .italic()
                  .foreground(foregroundColor(0.5))
                  .padX(10)
                  .padY(3)
                  .align("center")
                  .text(item.label);
                return {
                  node: placeholder,
                  // Its text follows `empty`, set after the row was built.
                  update: (next: Row) => {
                    if ("empty" in next) placeholder.text(next.label);
                  },
                };
              }
              let row!: SelectListRow<T>;
              let disposeScope!: () => void;
              ownerRoot((dispose) => {
                disposeScope = dispose;
                row = new SelectListRow(item, current, onChange, onDblClick, selectOnPress);
              });
              return {
                node: row,
                update: (next: Row) => {
                  if (!("empty" in next)) row.update(next);
                },
                dispose: disposeScope,
              };
            },
          ),
        );
      }),
    );
  }

  /** Sets the rows. */
  rows(value: readonly SelectListItem<T>[]): this {
    this.#items.set(value);
    return this;
  }

  /** Follows a signal with the rows. */
  bindRows(value: ReadSignal<readonly SelectListItem<T>[]>): this {
    return this.own(effect(() => this.rows(value.get())));
  }

  /** Shows the row with that id as selected (null: none). */
  value(id: T | null): this {
    this.#value.set(id);
    return this;
  }

  /** The id of the row shown as selected, or null. */
  getValue(): T | null {
    return this.#value.get();
  }

  /** Follows a signal with the selected row's id. */
  bindValue(value: ReadSignal<T | null>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * Sets the text shown when there are no rows.
   *
   * @wren-design label=Empty_Text
   */
  empty(text: string): this {
    this.#empty.set(text);
    return this;
  }

  /** The text shown when there are no rows. */
  getEmpty(): string {
    return this.#empty.get();
  }

  /** Follows a signal with the text shown when there are no rows. */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /**
   * Picks a row when the primary button goes down on it, as desktop list
   * boxes do, instead of on the click: a press that goes on to drag has
   * already picked the row it started on.
   */
  selectOnPress(value = true): this {
    this.#selectOnPress = value;
    return this;
  }

  /**
   * The user picked a row (a click, or a navigation key): its id.
   *
   * @wren-design
   */
  onChange(handler: (id: T) => void): this {
    this.#change.push(handler);
    return this;
  }

  /** The user double-clicked a row: its id (reported from the same click as
   *  `onChange`, so a refresh the change causes cannot lose it). */
  onItemDoubleClick(handler: (id: T) => void): this {
    this.#doubleClick.push(handler);
    return this;
  }
}
