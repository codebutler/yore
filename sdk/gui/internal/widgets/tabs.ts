// Retained Tabs widget (#950).

import type { Signal } from "../../reactive.ts";
import { Box } from "./box.ts";
import { Tab } from "./tab.ts";
import type { TabOption, TabsOptions } from "./tabs-types.ts";

export class Tabs<T extends string = string> extends Box {
  constructor(options: readonly TabOption<T>[], current: Signal<T>, opts: TabsOptions = {}) {
    const subtle = opts.variant === "subtle" || opts.subtle === true;
    super(subtle ? "tabs-subtle" : "tabs");
    this.semantics({ role: "tablist" });
    for (const option of options)
      this.child(new Tab(option, current, subtle ? "subtle" : undefined));
  }
}
