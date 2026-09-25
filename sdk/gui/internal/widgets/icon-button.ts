// Retained IconButton widget (#950).

import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { accentColor, foregroundColor, transparentColor } from "./widget.ts";

/** A standalone icon-only toolbar affordance. */
export class IconButton extends GhostButton {
  readonly #iconWidget: Icon;

  constructor(icon: string, label?: string) {
    super();
    this.#iconWidget = new Icon(icon).w(16).h(16);
    this.inlineFlex()
      .justify("center")
      .minW(28)
      .padX(4)
      .padY(3)
      .border(transparentColor())
      .rounded(3)
      .color(foregroundColor(0.9))
      .hover((style) => style.bg(foregroundColor(0.08)))
      .active((style) => style.bg(accentColor(0.18)))
      .child(this.#iconWidget);
    if (label !== undefined) this.tooltip(label).ariaLabel(label);
  }

  /** Swap the glyph — a toggle whose face shows its state. */
  iconName(name: string): this {
    this.#iconWidget.name(name);
    return this;
  }

  iconSize(px: number): this {
    this.#iconWidget.w(px).h(px);
    return this;
  }
}
