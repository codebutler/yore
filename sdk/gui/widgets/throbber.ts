// Retained compact activity glyph.

import { effect, type ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RIcon } from "./icon.ts";

export class RThrobber extends RBox {
  constructor(icon: string) {
    super("throbber");
    this.inlineFlex().justify("center");
    this.child(new RIcon(icon).w(18).h(18));
  }

  bindLoading(source: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        this.semantics({ busy: source.get() });
      }),
    );
  }
}
