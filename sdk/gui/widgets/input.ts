// Retained Input widget infrastructure (#950).

import { RTextControl } from "./text-control.ts";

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
}
