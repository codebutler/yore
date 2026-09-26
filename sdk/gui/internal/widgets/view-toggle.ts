// Retained ViewToggle widget (#950).

import { Style } from "../style.ts";
import type { ReadSignal, Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { accentColor, foregroundColor } from "./widget.ts";

export interface ViewToggleOption<T> {
  readonly value: T;
  readonly icon: string;
  readonly label: string;
}

export interface ViewToggleOptions<T> {
  readonly onChange?: (value: T) => void;
}

/** The retained list/icon view switch behind the stable toolkit API. */
export class ViewToggle<T> extends Box {
  constructor(
    options: readonly ViewToggleOption<T>[],
    current: Signal<T>,
    opts: ViewToggleOptions<T> = {},
  ) {
    super();
    this.flexRow().items("stretch").flexNone().border(accentColor(0.35)).bg(accentColor(0.06));

    options.forEach((option, index) => {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      const button = new Button("ghost-button")
        .inlineFlex()
        .flexNone()
        .justify("center")
        .minW(0)
        .w(28)
        .p(0)
        .rounded(0)
        .noBorder()
        .lineHeight(1)
        .color(foregroundColor())
        .hover(new Style().bg(accentColor(0.12)))
        .tooltip(option.label)
        .ariaLabel(option.label)
        .bindPressed(selected)
        .selectedStyle(new Style().bg(accentColor(0.22)).color(accentColor()))
        .child(new Icon(option.icon).w(16).h(16))
        .onClick(() => {
          if (current.get() === option.value) return;
          current.set(option.value);
          opts.onChange?.(option.value);
        });
      if (index > 0) button.borderLeft(accentColor(0.35));
      this.child(button);
    });
  }
}
