// Retained tab item infrastructure (#950).

import type { ReadSignal, Signal } from "../../../std/signal.ts";
import { connectedTabMinWidth } from "../tab-overflow.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Widget, autoLength } from "./widget.ts";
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

export class Tab<T extends string> extends Widget {
  constructor(
    option: TabOption<T>,
    current: Signal<T | "">,
    variant: TabsVariant,
    onActivate?: (value: T) => void,
    compact = false,
  ) {
    super("box");
    this.paint({ recipe: TAB_RECIPE[variant] });
    // A compact strip fits more tabs in a narrow window (a pager-sized one).
    if (compact) this.padX(7).gap(4);
    const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
    if (option.icon) this.child(new Icon(option.icon).w(16).h(16));
    // A connected tab shrinks when the strip runs out of room, so its label
    // needs a box of its own to ellipsize in (text-overflow does not apply to
    // the tab's own flex container). So does a label after a glyph, which is
    // a child like the glyph.
    if (option.iconOnly) this.tooltip(option.label).semantics({ label: option.label });
    else if (variant === "connected" || variant === "connected-bottom") {
      this.minW(
        connectedTabMinWidth(option.label.length, Boolean(option.icon), Boolean(option.trailing)),
      );
      this.child(new Text(option.label).style("inline").ellipsis().minW(0));
    } else if (option.icon) this.child(new Text(option.label).style("inline"));
    else this.text(option.label);
    if (option.end) this.mL(autoLength());
    this.semantics({ role: "tab", focusable: true })
      .bindSelected(selected)
      .onClick(() => {
        current.set(option.value);
        onActivate?.(option.value);
      });
    if (option.trailing) this.child(option.trailing);
  }
}
