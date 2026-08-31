// Retained ToolButton widget (#950).

import type { ReadSignal } from "../reactive.ts";
import { RButton } from "./button.ts";
import { RIcon } from "./icon.ts";
import { rAccent, rTransparent } from "./widget.ts";

export class RToolButton extends RButton {
  constructor(label?: string) {
    super("tool-button");
    if (label !== undefined) this.text(label);
  }

  bindActive(value: ReadSignal<boolean>): this {
    return this.pressed(value, (style) => style.bg(rAccent(0.22)).border(rAccent(0.7)));
  }

  override icon(name: string): this {
    return this.w(24)
      .h(22)
      .p(0)
      .border(rTransparent())
      .bg(rTransparent())
      .hover((style) => style.bg(rAccent(0.12)).border(rAccent(0.55)).color(rAccent()))
      .child(new RIcon(name).w(14).h(14));
  }
}
