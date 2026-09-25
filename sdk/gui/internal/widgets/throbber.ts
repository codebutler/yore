// Retained compact activity glyph.

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";

export class Throbber extends Box {
  constructor(icon: string) {
    super("throbber");
    this.inlineFlex().justify("center");
    this.child(new Icon(icon).w(18).h(18));
  }

  bindLoading(source: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        this.semantics({ busy: source.get() });
      }),
    );
  }
}
