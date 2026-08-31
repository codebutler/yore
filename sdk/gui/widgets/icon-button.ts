// Retained IconButton widget (#950).

import { RGhostButton } from "./ghost-button.ts";
import { RIcon } from "./icon.ts";
import { rAccent, rForeground, rTransparent } from "./widget.ts";

/** A standalone icon-only toolbar affordance. */
export class RIconButton extends RGhostButton {
  readonly #iconWidget: RIcon;

  constructor(icon: string, label?: string) {
    super();
    this.#iconWidget = new RIcon(icon).w(16).h(16);
    this.inlineFlex()
      .justify("center")
      .minW(28)
      .padX(4)
      .padY(3)
      .border(rTransparent())
      .rounded(3)
      .color(rForeground(0.9))
      .hover((style) => style.bg(rForeground(0.08)))
      .active((style) => style.bg(rAccent(0.18)))
      .child(this.#iconWidget);
    if (label !== undefined) this.tooltip(label).ariaLabel(label);
  }

  iconSize(px: number): this {
    this.#iconWidget.w(px).h(px);
    return this;
  }
}
