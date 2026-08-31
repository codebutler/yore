// Retained FormRow widget (#950).

import { RetainedNode } from "../retained.ts";
import { RBox } from "./box.ts";
import { RLabel } from "./label.ts";
import { autoLength } from "./widget.ts";

export class RFormRow extends RBox {
  readonly labelWidget: RLabel;

  constructor(
    labelText: string,
    control: RetainedNode | readonly RetainedNode[],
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
    this.labelWidget = new RLabel(labelText)
      .flexNone()
      .textAlign(opts.labelAlign ?? "right")
      .w(opts.labelWidth === "auto" ? autoLength() : (opts.labelWidth ?? 64));
    this.child(this.labelWidget);
    this.addChildren(Array.isArray(control) ? control : [control]);
  }
}
