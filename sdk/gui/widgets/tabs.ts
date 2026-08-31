// Retained Tabs widget (#950).

import type { Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RTab } from "./tab.ts";
import type { RTabOption, RTabsOptions } from "./tabs-types.ts";

export class RTabs<T extends string = string> extends RBox {
  constructor(options: readonly RTabOption<T>[], current: Signal<T>, opts: RTabsOptions = {}) {
    const subtle = opts.variant === "subtle" || opts.subtle === true;
    super(subtle ? "tabs-subtle" : "tabs");
    this.semantics({ role: "tablist" });
    for (const option of options)
      this.child(new RTab(option, current, subtle ? "subtle" : undefined));
  }
}
