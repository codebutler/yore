// Retained FormRow widget (#950).

import { WidgetNode } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Label } from "./label.ts";
import { autoLength } from "./widget.ts";

export class FormRow extends Box {
  readonly labelWidget: Label;

  constructor(
    labelText: string,
    control: WidgetNode | readonly WidgetNode[],
    opts: {
      labelWidth?: number | "auto";
      gap?: number;
      align?: "center" | "start";
      justify?: "between";
      labelAlign?: "left" | "right";
    } = {},
  ) {
    super();
    this.flexRow().gap(opts.gap ?? 8);
    if (opts.align) this.items(opts.align);
    if (opts.justify) this.justify(opts.justify);
    this.labelWidget = new Label(labelText)
      .flexNone()
      .textAlign(opts.labelAlign ?? "right")
      .w(opts.labelWidth === "auto" ? autoLength() : (opts.labelWidth ?? 64));
    this.child(this.labelWidget);
    this.addChildren(Array.isArray(control) ? control : [control]);
  }
}
