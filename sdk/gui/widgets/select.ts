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
    let group: { label: string; options: RSelectOption[] } | null = null;
    for (const entry of entries) {
      if (!isSelectOption(entry)) {
        group = { label: entry.header, options: [] };
        this.child(new ROptionGroup(group.label, group.options));
      } else if (group) {
        group.options.push(entry);
        const current = this.childNodes.at(-1);
        if (current instanceof ROptionGroup) {
          current.child(new ROption(entry.value, entry.label, entry.trailingIcon));
        }
      } else {
        this.child(new ROption(entry.value, entry.label, entry.trailingIcon));
      }
    }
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
