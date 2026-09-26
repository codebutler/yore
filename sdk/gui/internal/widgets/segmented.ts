// Segmented widget infrastructure (#950).

import type { ReadSignal, Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";

export interface SegmentedOptions<T> {
  readonly variant?: "tabs" | "pill";
  readonly onChange?: (value: T) => void;
}

export class Segmented<T extends string> extends Box {
  constructor(
    options: readonly { value: T; label: string }[],
    current: Signal<T>,
    opts: SegmentedOptions<T> = {},
  ) {
    const pill = opts.variant === "pill";
    super(pill ? "segmented-pill-bar" : "segmented-bar");
    for (const option of options) {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      this.child(
        new Button(pill ? "segmented-pill-item" : "segmented-item")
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
