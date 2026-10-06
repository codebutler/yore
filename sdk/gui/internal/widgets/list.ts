// Retained List widget (#950).

import type { WidgetEvent, WidgetEventResponse } from "../../../platform/renderer/types.ts";
import { effect, root as ownerRoot, signal, type ReadSignal } from "../../../std/signal.ts";
import { KeyedChildren, WidgetNode, type Dispose } from "../../widget-kernel.ts";
import { ListRow } from "./list-row.ts";
import { SelectionModel } from "./selection-model.ts";
import { Widget } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

export class List<T, K = T> extends Widget {
  #source: ReadSignal<readonly T[]> | null;
  #key: (value: T) => unknown = (value) => value;
  #row: ((value: ReadSignal<T>) => WidgetNode) | null = null;
  #wired = false;
  #cancelScroll: Dispose | null = null;
  readonly #selection = signal<SelectionModel<unknown> | null>(null);
  readonly #nodes = new Map<unknown, WidgetNode>();

  constructor(source: ReadSignal<readonly T[]> | null = null) {
    super("list");
    this.#source = source;
    this.own(() => this.#cancelScroll?.());
    this.semantics({ role: "list", focusable: true, tabIndex: 0 });
    this.onKeyEvent((event) => this.#onListKey(event));
  }

  bindItems(source: ReadSignal<readonly T[]>): this {
    if (this.#wired) throw new Error("retained list items are already bound");
    this.#source = source;
    this.#wire();
    return this;
  }

  key<NextKey>(key: (value: T) => NextKey): List<T, NextKey> {
    if (this.#wired) throw new Error("retained list key is already active");
    this.#key = key;
    return this as unknown as List<T, NextKey>;
  }

  row(render: (value: ReadSignal<T>) => WidgetNode): this {
    if (this.#wired) throw new Error("retained list row is already configured");
    this.#row = render;
    this.#wire();
    return this;
  }

  selection(model: SelectionModel<K>): this {
    this.#selection.set(model as SelectionModel<unknown>);
    return this;
  }

  #wire(): void {
    if (this.#wired || !this.#source || !this.#row) return;
    this.#wired = true;
    const source = this.#source;
    const render = this.#row;
    const keyed = new KeyedChildren<T, unknown>();
    this.own(() => keyed.dispose());
    this.own(
      effect(() => {
        this.replaceChildren(
          keyed.reconcile(source.get(), this.#key, (value) => {
            const recordKey = this.#key(value);
            const current = signal(value);
            let row!: ListRow;
            let disposeScope!: () => void;
            ownerRoot((dispose) => {
              disposeScope = dispose;
              row = widgetKernel(new ListRow()).semantics({ role: "listitem" });
              row.child(render(current));
              row.own(
                effect(() => {
                  const selection = this.#selection.get();
                  widgetKernel(row).semantics({ selected: selection?.isSelected(recordKey) });
                }),
              );
              widgetKernel(row).onPressEvent((event) => {
                const selection = this.#selection.get();
                if (!selection) return;
                const keys = source.get().map(this.#key);
                if (event.modifiers.shift) {
                  selection.selectRange(
                    keys,
                    recordKey,
                    event.modifiers.ctrl || event.modifiers.meta,
                  );
                } else {
                  selection.select(recordKey, {
                    toggle: event.modifiers.ctrl || event.modifiers.meta,
                    additive: event.modifiers.ctrl || event.modifiers.meta,
                  });
                }
              });
            });
            this.#nodes.set(recordKey, row);
            return {
              node: row,
              update: (next: T) => current.set(next),
              dispose: () => {
                if (this.#nodes.get(recordKey) === row) this.#nodes.delete(recordKey);
                disposeScope();
              },
            };
          }),
        );
      }),
    );
  }

  #onListKey(event: Extract<WidgetEvent, { type: "key" }>): WidgetEventResponse | void {
    if (event.kind !== "down" || !this.#source) return;
    const selection = this.#selection.get();
    if (!selection) return;
    const values = this.#source.get();
    if (!values.length) return;
    const keys = values.map(this.#key);
    const current = selection.anchor();
    const currentIndex = current === null ? -1 : keys.indexOf(current);
    let index: number;
    if (event.key === "ArrowDown") index = Math.min(keys.length - 1, currentIndex + 1);
    else if (event.key === "ArrowUp") index = Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1);
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = keys.length - 1;
    else if ((event.key === " " || event.key === "Enter") && currentIndex >= 0) {
      selection.select(keys[currentIndex], {
        toggle: selection.mode === "multiple",
        additive: true,
      });
      return { type: "consume" };
    } else return;
    const next = keys[index];
    if (event.modifiers.shift) {
      selection.selectRange(keys, next, event.modifiers.ctrl || event.modifiers.meta);
    } else {
      selection.select(next);
    }
    const environment = this.requireEnvironment();
    this.#cancelScroll?.();
    this.#cancelScroll = environment.services.scheduler.microtask(() => {
      this.#cancelScroll = null;
      if (this.environment !== environment || this.lifecycle !== "mounted") return;
      const node = this.#nodes.get(next);
      if (node?.lifecycle === "mounted") node.scrollIntoView("nearest");
    });
    return { type: "consume" };
  }
}
