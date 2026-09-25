// Retained TabbedPane widget (#950).

import type { Signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { fillTabStrip, tabStripRecipe } from "./tab.ts";
import type { TabOption, TabsOptions, TabsVariant } from "./tabs-types.ts";
import type { Widget } from "./widget.ts";

/** A strip of tabs over a host that holds their panes.
 *
 * The widget itself is only the STRIP — placing it is how a caller decides
 * whether the tabs sit above a body, inside a rail header, or beside
 * something else. `panes` is the body: `pane()` parents into it as well as
 * binding visibility, so a caller places two children and never repeats the
 * pane list. It is an ordinary Box, styled per caller when the majority
 * column shape is not what this surface wants (Spin's dev panes lay out in a
 * row, Help's rail scrolls).
 *
 * By default the two are the classic CONNECTED tab control: the strip draws
 * the frame's top rule, `panes` draws the other three sides on the window
 * colour, and the selected tab shares that colour and breaks the rule under
 * it. So place `panes` directly under the strip — no `gap` between them, or
 * the join opens — and pad inside `panes`, not around the strip. When the
 * control fills a window or rail edge to edge, inset the pair from that edge
 * so the frame does not double the window's own border. `variant: "subtle"`
 * (sub-panels) and `variant: "strip"` (a flat bar) leave `panes` unframed. */
export class TabbedPane<T extends string = string> extends Box {
  /** The pane host. Defaults to the shape every caller had built by hand: a
   *  column that claims the remaining space and may shrink below its content;
   *  framed when the tabs are connected. */
  readonly panes: Box;

  readonly #current: Signal<T>;
  readonly #changeCallbacks: Array<(value: T) => void> = [];

  constructor(options: readonly TabOption<T>[], current: Signal<T>, opts: TabsOptions = {}) {
    const variant: TabsVariant = opts.subtle === true ? "subtle" : (opts.variant ?? "connected");
    super(tabStripRecipe(variant));
    this.panes = new Box(variant === "connected" ? "tab-panel" : "plain").flexCol().grow().minH(0);
    this.#current = current;
    this.semantics({ role: "tablist" });
    fillTabStrip(this, options, current, variant, (value) => {
      for (const callback of this.#changeCallbacks) callback(value);
    });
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
