// Retained Select widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { ROption } from "./option.ts";
import { ROptionGroup } from "./option-group.ts";
import { isSelectOption, type RSelectEntry, type RSelectOption } from "./select-types.ts";
import { RWidget } from "./widget.ts";

export class RSelect extends RWidget {
  constructor(entries: readonly RSelectEntry[] = []) {
    super("select", "select");
    this.control({ enabled: true });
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
    this.replaceChildren(children);
    return this;
  }

  bindOptions(entries: ReadSignal<readonly RSelectEntry[]>): this {
    return this.own(effect(() => this.options(entries.get())));
  }

  value(value: string): this {
    return this.control({ value });
  }

  bindValue(value: ReadSignal<string>): this {
    return this.own(effect(() => this.control({ value: value.get() })));
  }

  onChange(handler: (value: string) => void): this {
    return this.onChangeEvent((event) => handler(event.value));
  }
}
