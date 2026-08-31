// Retained LabeledToolButton widget (#950).

import { RGhostButton } from "./ghost-button.ts";
import { RIcon } from "./icon.ts";
import { RLabel } from "./label.ts";
import { rAccent, rForeground } from "./widget.ts";

export class RLabeledToolButton extends RGhostButton {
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
      .color(rForeground(0.9))
      .cursor("pointer")
      .lineHeight(1)
      .hover((style) => style.border(rForeground(0.2)).bg(rForeground(0.06)))
      .active((style) => style.bg(rAccent(0.18)).border(rAccent(0.4)))
      .tooltip(label)
      .ariaLabel(label)
      .child(new RIcon(icon).w(22).h(22))
      .child(new RLabel(label).size(12));
  }
}
