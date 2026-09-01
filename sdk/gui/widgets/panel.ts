// Retained Panel widget (#950).

import type { ThemeColor } from "../../platform/renderer/types.ts";
import { RetainedNode } from "../retained.ts";
import { RBox } from "./box.ts";
import { RLabel } from "./label.ts";
import { rAccent, rForeground, rTransparent } from "./widget.ts";

export class RPanel extends RBox {
  readonly titleWidget?: RLabel;

  constructor(title?: string) {
    super();
    this.flexCol().gap(6).border(rAccent(0.3)).bg(rAccent(0.04)).padX(10).padY(8);
    if (title !== undefined) {
      this.titleWidget = new RLabel(title)
        .size(12)
        .uppercase()
        .letterSpacing(0.06)
        .color(rForeground(0.6));
      this.child(this.titleWidget);
    }
  }

  borderless(): this {
    return this.borderNone().bg(rTransparent()).padX(0).padY(0);
  }

  /** Accent-tinted header band across the panel width. This is the retained
   *  counterpart of the compatibility Panel's section-header recipe, kept
   *  here so app migrations do not duplicate its typography and spacing. */
  headerBand(
    children: RetainedNode | readonly RetainedNode[],
    color: ThemeColor = rAccent(0.16),
  ): this {
    const band = new RBox()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .size(15.2)
      .weight(700)
      .bg(color)
      .borderBottom(rForeground(0.12));
    band.addChildren(Array.isArray(children) ? children : [children]);
    this.insert(band, 0);
    return this;
  }
}
