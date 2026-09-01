// Retained StatusToggle widget (#950).

import { effect, type Signal } from "../reactive.ts";
import { RGhostButton } from "./ghost-button.ts";
import { RIcon } from "./icon.ts";
import { rAccent, rForeground, rTransparent } from "./widget.ts";

export class RStatusToggle extends RGhostButton {
  constructor(
    pressed: Signal<boolean>,
    opts: { icon: string | ((on: boolean) => string); tipOn: string; tipOff: string },
  ) {
    super();
    const icon = new RIcon(typeof opts.icon === "string" ? opts.icon : opts.icon(pressed.get()))
      .w(15)
      .h(15);
    this.inlineFlex()
      .justify("center")
      .flexNone()
      .padY(1)
      .padX(3)
      .noBorder()
      .bg(rTransparent())
      .color(rForeground(0.5))
      .hover((style) => style.color(rForeground(0.85)))
      .pressed(pressed, (style) => style.color(rAccent()))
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
