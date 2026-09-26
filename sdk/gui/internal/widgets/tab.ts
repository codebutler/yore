// Retained tab item infrastructure (#950).

import type { ReadSignal, Signal } from "../../reactive.ts";
import { Box } from "./box.ts";
import type { TabOption, TabsOptions } from "./tabs-types.ts";

export class Tab<T extends string> extends Box {
  constructor(
    option: TabOption<T>,
    current: Signal<T>,
    variant: TabsOptions["variant"],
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
