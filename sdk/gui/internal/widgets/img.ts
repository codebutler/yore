// Retained source-compatible Img widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Image } from "./image.ts";

/**
 * A lazily loaded picture that fits its box (pixel art stays crisp).
 *
 * @example
 * ```wren
 * import "gui/pictures" for Img
 * var logo = Img.new().src("img/icons/yore/wrench.svg")
 * ```
 *
 * @wren-control icon=images size=120x90 min=8x8 event=Click
 * @wren-category Pictures
 */
export class Img extends Image {
  /** Makes an empty picture. */
  constructor() {
    super();
    this.content({ imageLoading: "lazy" }).fill().pixelated().fit("contain");
  }

  /** Shows the picture at `value` (null: none). */
  src(value: string | null): this {
    return this.source(value);
  }

  /** `src()` that follows a signal. */
  bindSrc(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.src(value.get())));
  }

  /** How the picture fits its box: "contain", "cover" or "fill". */
  override objectFit(value: "contain" | "cover" | "fill"): this {
    return this.fit(value);
  }
}
