// Retained Panel widget (#950).

import type { ThemeColor } from "../../../platform/renderer/types.ts";
import { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { Span } from "./span.ts";
import { accentColor, foregroundColor, transparentColor, windowColor } from "./widget.ts";

export class Panel extends Box {
  readonly titleWidget?: Label;

  constructor(title?: string) {
    super();
    this.flexCol().gap(6).border(accentColor(0.3)).bg(accentColor(0.04)).padX(10).padY(8);
    if (title !== undefined) {
      this.titleWidget = new Label(title)
        .size(12)
        .uppercase()
        .letterSpacing(0.06)
        .color(foregroundColor(0.6));
      this.child(this.titleWidget);
    }
  }

  borderless(): this {
    return this.borderNone().bg(transparentColor()).padX(0).padY(0);
  }

  /** Accent-tinted header band across the panel width. This is the retained
   *  counterpart of the compatibility Panel's section-header recipe, kept
   *  here so app migrations do not duplicate its typography and spacing. */
  headerBand(
    children: WidgetNode | readonly WidgetNode[],
    color: ThemeColor = accentColor(0.16),
  ): this {
    const band = new Box()
      .flexRow()
      .gap(6)
      .padX(8)
      .padY(4)
      .size(15.2)
      .weight(700)
      .bg(color)
      .borderBottom(foregroundColor(0.12));
    band.addChildren(Array.isArray(children) ? children : [children]);
    this.insert(band, 0);
    return this;
  }

  /** A framed section of a settings or details page: a thin rounded border
   *  on the window's colour, and a band across the top with a glyph and the
   *  section's title. Its body is what you add after; it pads itself. */
  section(icon: string, title: string): this {
    return this.gap(0)
      .padX(0)
      .padY(0)
      .border(foregroundColor(0.15))
      .rounded(3)
      .clip()
      .bg(windowColor())
      .headerBand([new Icon(icon).w(16).h(16), new Span(title)]);
  }
}
