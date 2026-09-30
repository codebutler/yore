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
 * @wren-control icon=card-text size=56x48 min=40x36 event=Click
 * @wren-category Bars
 */
export class LabeledToolButton extends GhostButton {
  /** Makes a button showing the glyph `icon` over `label`. */
  constructor(icon = "star", label = "Button") {
    super();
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
      .child(new Icon(icon).w(22).h(22))
      .child(new Label(label).size(12));
  }
}
