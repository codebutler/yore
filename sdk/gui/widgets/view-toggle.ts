// Retained ViewToggle widget (#950).

import type { ReadSignal, Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RButton } from "./button.ts";
import { RIcon } from "./icon.ts";
import { rAccent, rForeground } from "./widget.ts";

export interface RViewToggleOption<T> {
  readonly value: T;
  readonly icon: string;
  readonly label: string;
}

export interface RViewToggleOptions<T> {
  readonly onChange?: (value: T) => void;
}

/**
 * The retained list/icon view switch. This is intentionally not exported as
 * the public `ViewToggle` yet: both current consumers belong to legacy
 * Toolbar trees and migrate with those complete ownership subtrees.
 */
export class RViewToggle<T> extends RBox {
  constructor(
    options: readonly RViewToggleOption<T>[],
    current: Signal<T>,
    opts: RViewToggleOptions<T> = {},
  ) {
    super();
    this.flexRow().items("stretch").flexNone().border(rAccent(0.35)).bg(rAccent(0.06));

    options.forEach((option, index) => {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      const button = new RButton("ghost-button")
        .inlineFlex()
        .justify("center")
        .minW(0)
        .w(28)
        .p(0)
        .rounded(0)
        .noBorder()
        .lineHeight(1)
        .color(rForeground())
        .hover((style) => style.bg(rAccent(0.12)))
        .tooltip(option.label)
        .ariaLabel(option.label)
        .pressed(selected, (style) => style.bg(rAccent(0.22)).color(rAccent()))
        .child(new RIcon(option.icon).w(16).h(16))
        .onClick(() => {
          if (current.get() === option.value) return;
          current.set(option.value);
          opts.onChange?.(option.value);
        });
      if (index > 0) button.borderLeft(rAccent(0.35));
      this.child(button);
    });
  }
}
