// Retained anchored listbox widget (#950).

import { signal, type Signal } from "../reactive.ts";
import { RWidget, rAccent } from "./widget.ts";

export interface RListboxOptions<T> {
  readonly anchor: RWidget;
  readonly renderRow: (item: T, index: number) => RWidget;
  readonly onActivate: (item: T, index: number) => void;
  readonly onHover?: (item: T, index: number) => void;
  readonly onDismiss?: () => void;
  readonly gap?: number;
  readonly matchWidth?: boolean;
}

export class RListbox<T> extends RWidget {
  readonly #options: RListboxOptions<T>;
  #rows: RWidget[] = [];
  #highlights: Signal<boolean>[] = [];
  #highlightIndex = -1;

  constructor(options: RListboxOptions<T>) {
    super("popover", "listbox");
    this.#options = options;
    this.fixed().hidden().semantics({ role: "listbox" }).interactions({ outsidePress: true });
    this.onOutsidePress(() => {
      options.onDismiss?.();
      this.dispose();
    });
  }

  setItems(items: readonly T[]): this {
    for (const row of this.#rows) row.dispose();
    this.#rows = [];
    this.#highlights = [];

    items.forEach((item, index) => {
      const highlighted = signal(index === this.#highlightIndex);
      const row = this.#options
        .renderRow(item, index)
        .semantics({ role: "option" })
        .selected(highlighted, (style) => style.bg(rAccent(0.32)).outline(rAccent(0.7), 1, -1))
        .onPointer((event) => {
          if (event.phase === "enter") this.#options.onHover?.(item, index);
          if (event.phase !== "down") return;
          this.#options.onActivate(item, index);
          return { type: "consume" };
        });
      this.child(row);
      this.#rows.push(row);
      this.#highlights.push(highlighted);
    });

    this.#position();
    this.#applyHighlight();
    return this;
  }

  highlight(index: number): this {
    this.#highlightIndex = index >= 0 && index < this.#rows.length ? index : -1;
    this.#applyHighlight();
    return this;
  }

  close(): void {
    this.dispose();
  }

  #applyHighlight(): void {
    this.#highlights.forEach((value, index) => value.set(index === this.#highlightIndex));
    const row = this.#rows[this.#highlightIndex];
    if (!row) return;
    queueMicrotask(() => {
      if (row.lifecycle === "mounted") row.scrollIntoView();
    });
  }

  #position(): void {
    this.flush();
    const anchor = this.#options.anchor.measure();
    this.left(anchor.left).top(anchor.bottom + (this.#options.gap ?? 4));
    if (this.#options.matchWidth) this.minW(anchor.width);
    this.hidden(false);
  }
}
