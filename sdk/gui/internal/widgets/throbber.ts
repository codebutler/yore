// Retained compact activity glyph.

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";

/**
 * A small activity glyph that says something is loading while it is busy.
 *
 * @wren-control icon=loader size=18x18 min=12x12 event=Click
 * @wren-category Status
 */
export class Throbber extends Box {
  /** Makes a throbber showing the glyph `icon`. */
  constructor(icon = "loader") {
    super("throbber");
    this.inlineFlex().justify("center");
    this.child(new Icon(icon).w(18).h(18));
  }

  /** Marks it busy (loading) or idle. */
  loading(on = true): this {
    return this.semantics({ busy: on });
  }

  /** Whether it is marked busy. */
  isLoading(): boolean {
    return this.state.semantics.busy === true;
  }

  /** `loading()` that follows a signal. */
  bindLoading(source: ReadSignal<boolean>): this {
    return this.own(effect(() => this.loading(source.get())));
  }
}
