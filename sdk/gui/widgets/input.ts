// Retained Input widget infrastructure (#950).

import { RTextControl } from "./text-control.ts";
import { rAccent, rForeground, rTransparent, rWindow } from "./widget.ts";

export class RInput extends RTextControl {
  constructor(opts: { bare?: boolean } = {}) {
    super("text-field", opts.bare ? "bare-input" : "input");
    this.minW(0);
    if (!opts.bare) this.grow().h(26).minH(26);
  }

  numeric(opts: { min: number; max: number; step?: number }): this {
    return this.control({
      inputType: "number",
      min: opts.min,
      max: opts.max,
      step: opts.step ?? 1,
    });
  }

  password(): this {
    return this.control({ inputType: "password" });
  }

  type(value: "text" | "search" | "url" | "color" | "date"): this {
    return this.control({ inputType: value });
  }

  /** Compact field that stays visually quiet until hover/focus. */
  flat(): this {
    return this.size(14)
      .letterSpacing(0.02)
      .color(rForeground(0.85))
      .bg(rTransparent())
      .border(rTransparent())
      .padY(2)
      .padX(6)
      .minW(0)
      .hover((style) => style.bg(rAccent(0.06)).border(rAccent(0.25)))
      .focusStyle((style) => style.bg(rWindow()).border(rAccent(0.55)).color(rForeground()));
  }
}
