// Retained Dot widget (#950).

import type { ThemeColor } from "../../platform/renderer/types.ts";
import type { ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";

export class RDot extends RBox {
  constructor(size = 8) {
    super();
    this.flexNone()
      .w(size)
      .h(size)
      .rounded(size / 2);
  }

  bindColor(value: ReadSignal<ThemeColor>): this {
    return this.bindBackground(value);
  }
}
