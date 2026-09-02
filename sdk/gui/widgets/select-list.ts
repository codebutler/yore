// Retained SelectList widget (#950).

import { computed, effect, root as ownerRoot, signal, type ReadSignal } from "../reactive.ts";
import { RetainedKeyedChildren, RetainedNode } from "../retained.ts";
import { Box } from "./box.ts";
import { Span } from "./span.ts";
import { Widget, accentColor, foregroundColor } from "./widget.ts";

export interface SelectListItem<T = string> {
  readonly id: T;
  readonly label: string;
  readonly leading?: RetainedNode;
}

export interface SelectListOptions<T> {
  readonly onChange?: (id: T) => void;
  readonly empty?: string;
}

class SelectListRow<T> extends Box {
  readonly #item: ReturnType<typeof signal<SelectListItem<T>>>;
  readonly #label = new Span().ellipsis();
  #leading: RetainedNode | null = null;

  constructor(item: SelectListItem<T>, current: ReadSignal<T | null>, onChange?: (id: T) => void) {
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
      .onClick(() => onChange?.(this.#item.get().id));
    this.own(effect(() => this.semantics({ selected: selected.get() })));
    this.own(
      effect(() => {
        const next = this.#item.get();
        this.#label.text(next.label);
        this.#replaceLeading(next.leading ?? null);
      }),
    );
  }

  update(item: SelectListItem<T>): void {
    this.#item.set(item);
  }

  #replaceLeading(next: RetainedNode | null): void {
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
    this.p(0).size(16).semantics({ role: "listbox" });

    type Row = SelectListItem<T> | { readonly empty: true; readonly label: string };
    const rows = computed<readonly Row[]>(() => {
      const values = items.get();
      return values.length
        ? values
        : [{ empty: true as const, label: options.empty ?? "(no items)" }];
    });
    const keyed = new RetainedKeyedChildren<Row, T | typeof EMPTY_ROW>();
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
                row = new SelectListRow(item, current, options.onChange);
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
