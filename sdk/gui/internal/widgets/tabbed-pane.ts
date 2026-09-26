// Retained TabbedPane widget (#950).

import type { Signal } from "../../reactive.ts";
import { Box } from "./box.ts";
import { Tab } from "./tab.ts";
import type { TabOption, TabsOptions } from "./tabs-types.ts";
import type { Widget } from "./widget.ts";

export class TabbedPane<T extends string = string> extends Box {
  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];

  constructor(options: readonly TabOption<T>[], current: Signal<T>, opts: TabsOptions = {}) {
    super(opts.variant === "subtle" ? "tabs-subtle" : "tabs");
    this.#current = current;
    this.semantics({ role: "tablist" });
    for (const option of options) {
      this.child(
        new Tab(option, current, opts.variant, (value) => {
          for (const callback of this.#changeCallbacks) callback(value);
        }),
      );
    }
  }

  pane(value: T, widget: Widget): this {
    widget.bindVisible({ get: () => this.#current.get() === value });
    return this;
  }

  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
