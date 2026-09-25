// Retained Tabs widget (#950).

import type { Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { fillTabStrip, tabStripRecipe } from "./tab.ts";
import type { TabOption, TabsOptions, TabsVariant } from "./tabs-types.ts";

/** A bare tab strip over a body the caller owns. It has no panel to connect
 *  to, so it draws `strip` (or `subtle`); a strip over panes that should read
 *  as one framed control is a `TabbedPane`. */
export class Tabs<T extends string = string> extends Box {
  constructor(
    options: readonly TabOption<T>[],
    current: Signal<T>,
    opts: Omit<TabsOptions, "variant"> & {
      readonly variant?: Exclude<TabsVariant, "connected">;
    } = {},
  ) {
    const variant = opts.variant === "subtle" || opts.subtle === true ? "subtle" : "strip";
    super(tabStripRecipe(variant));
    this.semantics({ role: "tablist" });
    fillTabStrip(this, options, current, variant);
  }
}
