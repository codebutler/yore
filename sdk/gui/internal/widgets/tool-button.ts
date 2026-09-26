// Retained ToolButton widget (#950).

import type { ReadSignal } from "../../reactive.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { accentColor, transparentColor } from "./widget.ts";

export class ToolButton extends Button {
  constructor(label?: string) {
    super("tool-button");
    if (label !== undefined) this.text(label);
  }

  bindActive(value: ReadSignal<boolean>): this {
    return this.bindPressed(value);
  }

  override icon(name: string): this {
    return this.w(24)
      .h(22)
      .p(0)
      .border(transparentColor())
      .bg(transparentColor())
      .hover((style) => style.bg(accentColor(0.12)).border(accentColor(0.55)).color(accentColor()))
      .child(new Icon(name).w(14).h(14));
  }
}
