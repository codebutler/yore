// Retained tab item infrastructure (#950).

import type { ReadSignal, Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import type { RTabOption, RTabsOptions } from "./tabs-types.ts";

export class RTab<T extends string> extends RBox {
  constructor(
    option: RTabOption<T>,
    current: Signal<T>,
    variant: RTabsOptions["variant"],
    onActivate?: (value: T) => void,
  ) {
    super(variant === "subtle" ? "tab-subtle" : "tab");
    const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
    this.text(option.label)
      .semantics({ role: "tab", focusable: true })
      .selected(selected, () => {})
      .onClick(() => {
        current.set(option.value);
        onActivate?.(option.value);
      })
      .onKeyEvent((event) => {
        if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
        current.set(option.value);
        onActivate?.(option.value);
        return { type: "consume" };
      });
    if (option.trailing) this.child(option.trailing);
  }
}
