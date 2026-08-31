// Retained TabbedPane widget (#950).

import type { Signal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RTab } from "./tab.ts";
import type { RTabOption, RTabsOptions } from "./tabs-types.ts";
import { RWidget } from "./widget.ts";

export class RTabbedPane<T extends string = string> extends RBox {
  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];

  constructor(options: readonly RTabOption<T>[], current: Signal<T>, opts: RTabsOptions = {}) {
    super(opts.variant === "subtle" ? "tabs-subtle" : "tabs");
    this.#current = current;
    this.semantics({ role: "tablist" });
    for (const option of options) {
      this.child(
        new RTab(option, current, opts.variant, (value) => {
          for (const callback of this.#changeCallbacks) callback(value);
        }),
      );
    }
  }

  pane(value: T, widget: RWidget): this {
    widget.bindVisible({ get: () => this.#current.get() === value });
    return this;
  }

  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
