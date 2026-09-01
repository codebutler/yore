// Retained Select widget (#950).

import { effect, signal, untrack, type ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { ROption } from "./option.ts";
import { ROptionGroup } from "./option-group.ts";
import { RSpan } from "./span.ts";
import { isSelectOption, type RSelectEntry, type RSelectOption } from "./select-types.ts";
import { percent, RWidget } from "./widget.ts";

const SELECT_CHEVRON_URL = new URL(
  "../../../img/icons/pixelarticons/chevron-down-2.svg",
  import.meta.url,
).href;

class RNativeSelect extends RWidget {
  constructor() {
    super("select");
    this.control({ enabled: true })
      .absolute()
      .inset(0)
      .wFull()
      .hFull()
      .opacity(0)
      .cursor("pointer");
  }
}

export class RSelect extends RBox {
  readonly #entries = signal<readonly RSelectEntry[]>([]);
  readonly #value = signal("");
  readonly #changeHandlers: Array<(value: string) => void> = [];
  readonly #select: RNativeSelect;
  readonly #label: RSpan;

  constructor(entries: readonly RSelectEntry[] = []) {
    super("select");
    this.#select = new RNativeSelect().onChangeEvent((event) => {
      if (event.value === this.#value.get()) return;
      this.#value.set(event.value);
      for (const handler of this.#changeHandlers) handler(event.value);
    });
    this.#label = new RSpan().noPointer();
    this.children([
      this.#select,
      this.#label,
      new RSpan()
        .absolute()
        .right(3)
        .top(percent(50))
        .mT(-7)
        .w(14)
        .h(14)
        .noPointer()
        .opacity(0.55)
        .mask(SELECT_CHEVRON_URL),
    ]);
    this.own(
      effect(() => {
        const value = this.#value.get();
        const selected = this.#entries
          .get()
          .filter(isSelectOption)
          .find((entry) => entry.value === value);
        this.#label.text(selected?.label ?? "");
      }),
    );
    this.options(entries);
  }

  options(entries: readonly RSelectEntry[]): this {
    const children: RWidget[] = [];
    let group: { label: string; options: RSelectOption[] } | null = null;
    for (const entry of entries) {
      if (!isSelectOption(entry)) {
        group = { label: entry.header, options: [] };
        children.push(new ROptionGroup(group.label, group.options));
      } else if (group) {
        group.options.push(entry);
        const current = children.at(-1);
        if (current instanceof ROptionGroup) {
          current.child(new ROption(entry.value, entry.label, entry.trailingIcon));
        }
      } else {
        children.push(new ROption(entry.value, entry.label, entry.trailingIcon));
      }
    }
    this.#entries.set(entries);
    this.#select.replaceChildren(children);
    const selectable = entries.filter(isSelectOption);
    const current = untrack(() => this.#value.get());
    const value = selectable.some((entry) => entry.value === current)
      ? current
      : (selectable[0]?.value ?? "");
    this.#value.set(value);
    this.#select.control({ value });
    return this;
  }

  bindOptions(entries: ReadSignal<readonly RSelectEntry[]>): this {
    return this.own(effect(() => this.options(entries.get())));
  }

  value(value: string): this {
    this.#value.set(value);
    this.#select.control({ value });
    return this;
  }

  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  onChange(handler: (value: string) => void): this {
    this.#changeHandlers.push(handler);
    return this;
  }

  getValue(): string {
    return this.#value.get();
  }

  disabled(value = true): this {
    this.#select.control({ enabled: !value });
    return this.opacity(value ? 0.55 : 1).cursor(value ? "default" : "pointer");
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.disabled(value.get())));
  }

  override ariaLabel(value: string): this {
    super.ariaLabel(value);
    this.#select.ariaLabel(value);
    return this;
  }

  override focus(preventScroll = false): this {
    this.#select.focus(preventScroll);
    return this;
  }

  override blur(): this {
    this.#select.blur();
    return this;
  }

  override activate(): this {
    this.#select.activate();
    return this;
  }
}
