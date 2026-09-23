// Retained SelectList widget (#950).

import {
  listNavigationIndex,
  listNavigationKey,
  listPageSize,
  listViewportHeight,
} from "../list-navigation.ts";
import { computed, effect, root as ownerRoot, signal, type ReadSignal } from "../reactive.ts";
import { KeyedChildren, WidgetNode } from "../widget-kernel.ts";
import { Box } from "./box.ts";
import { Span } from "./span.ts";
import { Widget, accentColor, foregroundColor } from "./widget.ts";

export interface SelectListItem<T = string> {
  readonly id: T;
  readonly label: string;
  readonly leading?: WidgetNode;
  /** Draw the row dimmed — still selectable (the History panel's undone
   *  steps, which a click redoes). */
  readonly muted?: boolean;
}

export interface SelectListOptions<T> {
  readonly onChange?: (id: T) => void;
  /** The second press of a double-click. Reported from the same click as
   *  `onChange`, so a selection refresh cannot dispose the row before a
   *  separate double-click listener sees it. */
  readonly onDblClick?: (id: T) => void;
  readonly empty?: string;
  /** Pick a row when the primary button goes DOWN on it, as desktop list
   *  boxes do, instead of on the click: a press that goes on to drag
   *  (Wrench's Draggable ListBox) has already picked the row it started on.
   *  Default false: the row is picked by its click. */
  readonly selectOnPress?: boolean;
}

class SelectListRow<T> extends Box {
  readonly #item: ReturnType<typeof signal<SelectListItem<T>>>;
  readonly #label = new Span().ellipsis();
  #leading: WidgetNode | null = null;
  #muted = false;

  constructor(
    item: SelectListItem<T>,
    current: ReadSignal<T | null>,
    onChange?: (id: T) => void,
    onDblClick?: (id: T) => void,
    selectOnPress = false,
  ) {
    super();
    this.#item = signal(item);
    const selected = computed(() => current.get() === this.#item.get().id);
    this.flexRow()
      .gap(6)
      .padX(10)
      .padY(3)
      .cursor("pointer")
      .color(foregroundColor(0.85))
      .ellipsis()
      .hover((style) => style.bg(accentColor(0.1)))
      .selected(selected, (style) => style.bg(accentColor(0.28)).color(foregroundColor()))
      .semantics({ role: "option", selected: selected.get() })
      .child(this.#label)
      .onClick((sample) => {
        const id = this.#item.get().id;
        if (!selectOnPress) onChange?.(id);
        if (sample.clickCount > 1) onDblClick?.(id);
      });
    if (selectOnPress)
      this.onPointer((sample) => {
        if (sample.phase === "down" && sample.primary && sample.button === 0)
          onChange?.(this.#item.get().id);
      });
    this.own(effect(() => this.semantics({ selected: selected.get() })));
    this.own(
      effect(() => {
        const next = this.#item.get();
        this.#label.text(next.label);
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

  #replaceLeading(next: WidgetNode | null): void {
    if (next === this.#leading) return;
    if (this.#leading) this.#leading.dispose();
    this.#leading = next;
    if (next) this.insert(next, 0);
  }
}

const EMPTY_ROW = Symbol("select-list-empty");

/** A reactive single-column listbox with keyed, identity-preserving rows. */
export class SelectList<T = string> extends Widget {
  constructor(
    items: ReadSignal<readonly SelectListItem<T>[]>,
    current: ReadSignal<T | null>,
    options: SelectListOptions<T> = {},
  ) {
    super("list");
    // One Tab stop for the whole list (roving selection): rows stay
    // unfocusable, a click on a row focuses the list, and while it holds focus
    // the navigation keys move the selection through the same onChange a
    // click reports.
    this.p(0)
      .size(16)
      .semantics({ role: "listbox", focusable: true })
      .focusStop()
      .focusStyle((style) => style.outline(accentColor(0.55), 1, -1, "dashed"))
      .onKeyEvent((event) => {
        if (event.kind !== "down" || event.composing) return;
        const key = listNavigationKey(event);
        if (!key) return;
        const values = items.get();
        const index = values.findIndex((item) => item.id === current.get());
        const page =
          key === "PageUp" || key === "PageDown"
            ? listPageSize(listViewportHeight(this), this.childNodes[0]?.measure().height ?? 0)
            : 1;
        const next = listNavigationIndex(key, index, values.length, page);
        const item = values[next];
        if (!item) return { type: "consume" };
        if (next !== index) options.onChange?.(item.id);
        // Rows follow `items` order one-to-one (the empty placeholder only
        // exists when there are no items), so the model index names the row.
        this.childNodes[next]?.scrollIntoView();
        return { type: "consume" };
      });

    type Row = SelectListItem<T> | { readonly empty: true; readonly label: string };
    const rows = computed<readonly Row[]>(() => {
      const values = items.get();
      return values.length
        ? values
        : [{ empty: true as const, label: options.empty ?? "(no items)" }];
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
                return {
                  node: new Box()
                    .italic()
                    .color(foregroundColor(0.5))
                    .padX(10)
                    .padY(3)
                    .align("center")
                    .text(item.label),
                };
              }
              let row!: SelectListRow<T>;
              let disposeScope!: () => void;
              ownerRoot((dispose) => {
                disposeScope = dispose;
                row = new SelectListRow(
                  item,
                  current,
                  options.onChange,
                  options.onDblClick,
                  options.selectOnPress,
                );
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
}
