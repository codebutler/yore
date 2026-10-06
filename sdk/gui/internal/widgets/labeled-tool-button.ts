// Retained LabeledToolButton widget (#950).

import { Style } from "../style.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { accentColor, foregroundColor } from "./widget.ts";

/**
 * A toolbar button with its icon over its label — Archiver's Open/Extract
 * strip, Machines' manager toolbar.
 *
 * @example
 * ```wren
 * import "gui/bars" for LabeledToolButton
 * var open = LabeledToolButton.new("folder", "Open")
 * open.onClick {|e| System.print("open") }
 * ```
 *
 * @wren-control icon=card-text size=56x48 min=40x36 omit=text event=Click
 * @wren-category Bars
 */
export class LabeledToolButton extends GhostButton {
  readonly #icon: Icon;
  readonly #label: Label;
  #iconName: string;
  #labelText: string;

  /** Makes a button showing the glyph `icon` over `label`. */
  constructor(icon = "star", label = "Button") {
    super();
    this.#iconName = icon;
    this.#labelText = label;
    this.#icon = new Icon(icon).w(22).h(22);
    this.#label = new Label(label).size(12);
    this.flexCol()
      .items("center")
      .justify("center")
      .gap(3)
      .minW(56)
      .padX(8)
      .padY(5)
      .rounded(4)
      .paintForeground(foregroundColor(0.9))
      .cursor("pointer")
      .lineHeight(1)
      .hover(new Style().border(foregroundColor(0.2)).background(foregroundColor(0.06)))
      .active(new Style().background(accentColor(0.18)).border(accentColor(0.4)))
      .tooltip(label)
      .ariaLabel(label)
      .child(this.#icon)
      .child(this.#label);
  }

  /**
   * The glyph over the label.
   *
   * @wren-design label=Icon
   */
  iconName(name: string): this {
    this.#iconName = name;
    this.#icon.name(name);
    return this;
  }

  /** The glyph over the label. */
  getIconName(): string {
    return this.#iconName;
  }

  /**
   * The label under the glyph (also its tooltip and accessible name).
   *
   * @wren-design
   */
  label(text: string): this {
    this.#labelText = text;
    this.#label.text(text);
    return this.tooltip(text).ariaLabel(text);
  }

  /** The label under the glyph. */
  getLabel(): string {
    return this.#labelText;
  }
}
