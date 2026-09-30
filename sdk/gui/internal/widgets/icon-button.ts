// Retained IconButton widget (#950).

import { Style } from "../style.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { accentColor, foregroundColor, transparentColor } from "./widget.ts";

/**
 * A standalone icon-only button, outside a toolbar.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for IconButton
 * var refresh = IconButton.new("reload", "Refresh")
 * refresh.onClick {|e| System.print("refresh") }
 * ```
 *
 * @wren-control icon=cursor-minimal size=28x24 min=16x16 omit=text event=Click
 * @wren-category Common
 */
export class IconButton extends GhostButton {
  readonly #iconWidget: Icon;
  #icon: string;

  /** Makes a button showing the glyph `icon`; `label` is its tooltip and accessible name. */
  constructor(icon = "star", label?: string) {
    super();
    this.#icon = icon;
    this.#iconWidget = new Icon(icon).w(16).h(16);
    this.inlineFlex()
      .justify("center")
      .minW(28)
      .padX(4)
      .padY(3)
      .border(transparentColor())
      .rounded(3)
      .paintForeground(foregroundColor(0.9))
      .hover(new Style().background(foregroundColor(0.08)))
      .active(new Style().background(accentColor(0.18)))
      .child(this.#iconWidget);
    if (label !== undefined) this.tooltip(label).ariaLabel(label);
  }

  /**
   * Swap the glyph — a toggle whose face shows its state.
   *
   * @wren-design
   */
  iconName(name: string): this {
    this.#icon = name;
    this.#iconWidget.name(name);
    return this;
  }

  /** The glyph it shows. */
  getIconName(): string {
    return this.#icon;
  }

  /** Sets the glyph's size in pixels (16 by default). */
  iconSize(px: number): this {
    this.#iconWidget.w(px).h(px);
    return this;
  }
}
