// Retained tab item infrastructure (#950).

import type { ReadSignal, Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Text } from "./text.ts";
import type { TabOption, TabsVariant } from "./tabs-types.ts";

const STRIP_RECIPE = {
  strip: "tabs",
  subtle: "tabs-subtle",
  connected: "tabs-connected",
  "connected-bottom": "tabs-connected-bottom",
} as const satisfies Record<TabsVariant, string>;

const TAB_RECIPE = {
  strip: "tab",
  subtle: "tab-subtle",
  connected: "tab-connected",
  "connected-bottom": "tab-connected-bottom",
} as const satisfies Record<TabsVariant, string>;

export function tabStripRecipe(variant: TabsVariant): (typeof STRIP_RECIPE)[TabsVariant] {
  return STRIP_RECIPE[variant];
}

export class Tab<T extends string> extends Box {
  constructor(
    option: TabOption<T>,
    current: Signal<T>,
    variant: TabsVariant,
    onActivate?: (value: T) => void,
  ) {
    super();
    this.paint({ recipe: TAB_RECIPE[variant] });
    const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
    // A connected tab shrinks when the strip runs out of room, so its label
    // needs a box of its own to ellipsize in (text-overflow does not apply to
    // the tab's own flex container).
    if (variant === "connected" || variant === "connected-bottom")
      this.child(new Text(option.label).style("inline").ellipsis().minW(0));
    else this.text(option.label);
    this.semantics({ role: "tab", focusable: true })
      .bindSelected(selected)
      .onClick(() => {
        current.set(option.value);
        onActivate?.(option.value);
      });
    if (option.trailing) this.child(option.trailing);
  }
}
