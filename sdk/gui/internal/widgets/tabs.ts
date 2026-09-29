// Retained Tabs widget (#950).

import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { fillTabStrip, tabStripRecipe } from "./tab.ts";
import type { TabOption, TabsOptions } from "./tabs-types.ts";

/**
 * A bare tab strip over a body the caller owns. Its `value` is the selected
 * tab's value; a click or an arrow key changes it and reports the new one
 * through `onChange`. It has no panel to connect to, so it draws `strip` (or
 * `subtle`); a strip over panes that should read as one framed control is a
 * `TabbedPane`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Tabs
 * var views = Tabs.new([{"value": "all", "label": "All"}, {"value": "mine", "label": "Mine"}])
 * System.print(views.value) //> all
 * views.value = "mine"
 * System.print(views.value) //> mine
 * ```
 *
 * @example
 * ```ts
 * import { Tabs } from "../../sdk/gui/toolkit.ts";
 * import { signal } from "../../sdk/std/signal.ts";
 * const view = signal("all");
 * const tabs = new Tabs([{ value: "all", label: "All" }, { value: "mine", label: "Mine" }])
 *   .bindValue(view)
 *   .onChange((value) => view.set(value));
 * ```
 *
 * @wren-control icon=tab size=240x28 min=40x20 event=Change
 * @wren-category Bars
 */
export class Tabs<T extends string = string> extends Box {
  readonly #current;
  readonly #changeCallbacks: Array<(value: T) => void> = [];

  /** Makes a strip of the tabs `options`, the first selected. */
  constructor(options: readonly TabOption<NoInfer<T>>[] = [], opts: TabsOptions = {}) {
    const variant = opts.variant === "subtle" || opts.subtle === true ? "subtle" : "strip";
    super(tabStripRecipe(variant));
    this.#current = signal<T>((options[0]?.value ?? "") as T);
    this.semantics({ role: "tablist" });
    fillTabStrip(this, options, this.#current, variant, (value) => {
      for (const callback of this.#changeCallbacks) callback(value);
    });
  }

  /** Selects the tab whose value is `value`. */
  value(value: T): this {
    this.#current.set(value);
    return this;
  }

  /** The selected tab's value. */
  getValue(): T {
    return this.#current.get();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<T>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * Runs when the user selects another tab, with its value.
   *
   * @wren-design
   */
  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
