// Retained LabeledToolButton widget (#950).

import { Style } from "../style.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { accentColor, foregroundColor } from "./widget.ts";

export class LabeledToolButton extends GhostButton {
  constructor(icon: string, label: string) {
    super();
    this.flexCol()
      .items("center")
      .justify("center")
      .gap(3)
      .minW(56)
      .padX(8)
      .padY(5)
      .rounded(4)
      .color(foregroundColor(0.9))
      .cursor("pointer")
      .lineHeight(1)
      .hover(new Style().border(foregroundColor(0.2)).bg(foregroundColor(0.06)))
      .active(new Style().bg(accentColor(0.18)).border(accentColor(0.4)))
      .tooltip(label)
      .ariaLabel(label)
      .child(new Icon(icon).w(22).h(22))
      .child(new Label(label).size(12));
  }
}
