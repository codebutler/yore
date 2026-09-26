// Retained Dot widget (#950).

import type { Color } from "../../../std/color.ts";
import { computed, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";

export class Dot extends Box {
  constructor(size = 8) {
    super();
    this.flexNone()
      .w(size)
      .h(size)
      .rounded(size / 2);
  }

  bindColor(value: ReadSignal<Color>): this {
    return this.bindBackground(value);
  }

  ring(color: Color): this {
    return this.shadow(color, 0, 0, 0, 1, true);
  }

  bindRing(value: ReadSignal<Color>): this {
    return this.bindShadows(
      computed(() => [
        {
          offsetX: 0,
          offsetY: 0,
          blur: 0,
          spread: 1,
          color: value.get(),
          inset: true,
        },
      ]),
    );
  }

  glow(blurColor: Color, ringColor = blurColor): this {
    return this.shadows([
      { offsetX: 0, offsetY: 0, blur: 6, spread: 0, color: blurColor },
      { offsetX: 0, offsetY: 0, blur: 0, spread: 2, color: ringColor },
    ]);
  }
}
