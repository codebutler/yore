// Retained compact activity glyph.

import { effect, type ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RIcon } from "./icon.ts";

export class RThrobber extends RBox {
  readonly #glyph: RIcon;

  constructor(icon: string) {
    super();
    this.inlineFlex().justify("center");
    this.#glyph = new RIcon(icon).w(18).h(18).motion(["transform"], 450, "linear");
    this.child(this.#glyph);
  }

  bindLoading(source: ReadSignal<boolean>): this {
    return this.own(
      effect(() => {
        this.#glyph.rotateY(source.get() ? 180 : 0);
      }),
    );
  }
}
