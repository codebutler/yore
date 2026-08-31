// Retained RSegmented widget infrastructure (#950).

import type { ReadSignal, Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RButton } from "./button.ts";

export interface RSegmentedOptions<T> {
  readonly variant?: "tabs" | "pill";
  readonly onChange?: (value: T) => void;
}

export class RSegmented<T extends string> extends RBox {
  constructor(
    options: readonly { value: T; label: string }[],
    current: Signal<T>,
    opts: RSegmentedOptions<T> = {},
  ) {
    const pill = opts.variant === "pill";
    super(pill ? "segmented-pill-bar" : "segmented-bar");
    for (const option of options) {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      this.child(
        new RButton(pill ? "segmented-pill-item" : "segmented-item")
          .text(option.label)
          .bindPressed(selected)
          .onClick(() => {
            if (current.get() === option.value) return;
            current.set(option.value);
            opts.onChange?.(option.value);
          }),
      );
    }
  }
}
