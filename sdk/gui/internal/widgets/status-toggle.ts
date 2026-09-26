// Retained StatusToggle widget (#950).

import { Style } from "../style.ts";
import { effect, type Signal } from "../../../std/signal.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { accentColor, foregroundColor, transparentColor } from "./widget.ts";

export class StatusToggle extends GhostButton {
  constructor(
    pressed: Signal<boolean>,
    opts: { icon: string | ((on: boolean) => string); tipOn: string; tipOff: string },
  ) {
    super();
    const icon = new Icon(typeof opts.icon === "string" ? opts.icon : opts.icon(pressed.get()))
      .w(15)
      .h(15);
    this.inlineFlex()
      .justify("center")
      .flexNone()
      .padY(1)
      .padX(3)
      .noBorder()
      .bg(transparentColor())
      .color(foregroundColor(0.5))
      .hover(new Style().color(foregroundColor(0.85)))
      .bindPressed(pressed)
      .selectedStyle(new Style().color(accentColor()))
      .onClick(() => pressed.set(!pressed.get()))
      .child(icon);
    this.own(
      effect(() => {
        const on = pressed.get();
        if (typeof opts.icon === "function") icon.name(opts.icon(on));
        const tip = on ? opts.tipOn : opts.tipOff;
        this.tooltip(tip).ariaLabel(tip);
      }),
    );
  }
}
