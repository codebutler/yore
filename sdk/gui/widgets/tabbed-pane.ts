// Retained TabbedPane widget (#950).

import type { Signal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Tab } from "./tab.ts";
import type { TabOption, TabsOptions } from "./tabs-types.ts";
import type { Widget } from "./widget.ts";

/** A strip of tabs over a host that holds their panes.
 *
 * The widget itself is only the STRIP — placing it is how a caller decides
 * whether the tabs sit above a body, inside a rail header, or beside
 * something else. `panes` is the body: `pane()` parents into it as well as
 * binding visibility, so a caller places two children and never repeats the
 * pane list. It is an ordinary Box, styled per caller when the majority
 * column shape is not what this surface wants (Spin's dev panes lay out in a
 * row, Help's rail scrolls). */
export class TabbedPane<T extends string = string> extends Box {
  /** The pane host. Defaults to the shape every caller had built by hand: a
   *  column that claims the remaining space and may shrink below its content. */
  readonly panes: Box = new Box().flexCol().grow().minH(0);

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
    this.panes.child(widget);
    return this;
  }

  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
