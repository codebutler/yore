// Retained RSegmented widget infrastructure (#950).

import type { ReadSignal, Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RButton } from "./button.ts";

export class RSegmented<T extends string> extends RBox {
  constructor(
    options: readonly { value: T; label: string }[],
    current: Signal<T>,
    opts: { onChange?: (value: T) => void } = {},
  ) {
    super("segmented-bar");
    for (const option of options) {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      this.child(
        new RButton("segmented-item")
          .text(option.label)
          .bindPressed(selected)
          .onClick(() => {
            current.set(option.value);
            opts.onChange?.(option.value);
          }),
      );
    }
  }
}
