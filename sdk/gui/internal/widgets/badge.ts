// Retained Badge widget (#950; toolkit consolidation PR 5 folded Dot in).

import type { Color } from "../../../std/color.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { PaintState } from "../../../platform/renderer/types.ts";
import { Widget, accentColor, foregroundColor, transparentColor } from "./widget.ts";

/**
 * A small rounded pill for a count or a status ("3", "new"), or — with
 * `dot(size)` — a round status light with no text (online, busy, off).
 *
 * @example
 * ```wren
 * import "gui/status" for Badge
 * import "std/color" for Color
 * var unread = Badge.new("12")
 * System.print(unread.text) //> 12
 * var online = Badge.new().dot(10).light(Color.success)
 * ```
 *
 * @wren-control icon=circle size=28x16 min=4x4 event=Click
 * @wren-category Status
 */
export class Badge extends Widget {
  #light: Color | null = null;
  #unlit: { saved: boolean; value: PaintState["background"] } = { saved: false, value: undefined };
  #ring: Color | null = null;
  #unringed: { saved: boolean; value: PaintState["shadow"] } = { saved: false, value: undefined };

  /** Makes a badge, with its text if one is given. */
  constructor(text?: string) {
    super("badge");
    this.rounded(8)
      .padX(5)
      .padY(0)
      .size(11)
      .paintBackground(accentColor(0.25))
      .paintForeground(foregroundColor());
    if (text !== undefined) this.text(text);
  }

  /** Makes the badge a round light `size` pixels across, with no text and
   *  no colour until it is lit (`light`). */
  dot(size = 8): this {
    return this.text("")
      .block()
      .flexNone()
      .padX(0)
      .padY(0)
      .w(size)
      .h(size)
      .rounded(size / 2)
      .paintBackground(transparentColor());
  }

  /** Fills the badge with a colour (a dot's light). */
  light(color: Color | null): this {
    if (!this.#unlit.saved) this.#unlit = { saved: true, value: this.state.paint.background };
    this.#light = color;
    return color === null
      ? this.paint({ background: this.#unlit.value })
      : this.paintBackground(color);
  }

  /** The colour `light` filled the badge with, or null where it is not lit (its own look). */
  getLight(): Color | null {
    return this.#light;
  }

  /** `light()` that follows a signal. */
  bindLight(value: ReadSignal<Color>): this {
    return this.own(effect(() => this.light(value.get())));
  }

  /** Draws a 1px ring inside the badge's edge. */
  ring(color: Color | null): this {
    if (!this.#unringed.saved) this.#unringed = { saved: true, value: this.state.paint.shadow };
    this.#ring = color;
    return color === null
      ? this.paint({ shadow: this.#unringed.value })
      : this.shadow(color, 0, 0, 0, 1, true);
  }

  /** The colour of the ring `ring` drew inside the badge's edge, or null where there is none. */
  getRing(): Color | null {
    return this.#ring;
  }

  /** `ring()` that follows a signal. */
  bindRing(value: ReadSignal<Color>): this {
    return this.own(effect(() => this.ring(value.get())));
  }

  /** Makes the badge glow: a soft halo in `blurColor` and a 2px ring. */
  glow(blurColor: Color, ringColor = blurColor): this {
    return this.shadows([
      { offsetX: 0, offsetY: 0, blur: 6, spread: 0, color: blurColor },
      { offsetX: 0, offsetY: 0, blur: 0, spread: 2, color: ringColor },
    ]);
  }
}
