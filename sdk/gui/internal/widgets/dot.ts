// Retained Dot widget (#950).

import type { Color } from "../../../std/color.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";

/**
 * A round status light — online, busy, off.
 *
 * @example
 * ```wren
 * import "gui/status" for Dot
 * import "std/color" for Color
 * var online = Dot.new(10).light(Color.success)
 * ```
 *
 * @wren-control icon=target size=10x10 min=4x4 event=Click
 * @wren-category Status
 */
export class Dot extends Box {
  /** Makes a dot `size` pixels across. */
  constructor(size = 8) {
    super();
    this.flexNone()
      .w(size)
      .h(size)
      .rounded(size / 2);
  }

  /** Lights the dot in a colour. */
  light(color: Color): this {
    return this.paintBackground(color);
  }

  /** `light()` that follows a signal. */
  bindLight(value: ReadSignal<Color>): this {
    return this.own(effect(() => this.light(value.get())));
  }

  /** Draws a 1px ring inside the dot's edge. */
  ring(color: Color): this {
    return this.shadow(color, 0, 0, 0, 1, true);
  }

  /** `ring()` that follows a signal. */
  bindRing(value: ReadSignal<Color>): this {
    return this.own(effect(() => this.ring(value.get())));
  }

  /** Makes the dot glow: a soft halo in `blurColor` and a 2px ring. */
  glow(blurColor: Color, ringColor = blurColor): this {
    return this.shadows([
      { offsetX: 0, offsetY: 0, blur: 6, spread: 0, color: blurColor },
      { offsetX: 0, offsetY: 0, blur: 0, spread: 2, color: ringColor },
    ]);
  }
}
