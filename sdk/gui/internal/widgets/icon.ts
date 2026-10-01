// Retained Icon widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Widget } from "./widget.ts";

function iconName(value: string): string {
  return value.startsWith("px-") ? value.slice(3) : value;
}

/**
 * A pixel icon from the desktop's glyph set ("folder", "play", …), tinted in
 * the text colour.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Icon
 * var glyph = Icon.new("folder")
 * glyph.name("folder-open")
 * ```
 *
 * @wren-control icon=smile size=16x16 min=8x8 event=Click
 * @wren-category Pictures
 */
export class Icon extends Widget {
  /** Makes an icon showing the glyph `name` (a star when none is given). */
  constructor(name = "star") {
    super("icon");
    this.content({ icon: iconName(name) }).semantics({ focusable: false });
  }

  /** Shows another glyph. */
  name(value: string): this {
    return this.content({ icon: iconName(value) });
  }

  /** `name()` that follows a signal. */
  bindName(value: ReadSignal<string>): this {
    return this.own(effect(() => this.name(value.get())));
  }
}
