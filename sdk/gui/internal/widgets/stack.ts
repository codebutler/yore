// Retained Stack widget (#950).

import { WidgetNode } from "../../widget-kernel.ts";
import { Widget, insets } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

export class Stack extends Widget {
  constructor() {
    super("stack");
    this.layout({ mode: "stack" });
  }

  override append(child: WidgetNode): this {
    widgetKernel(child).layout({ position: "absolute", inset: insets(0) });
    return super.append(child);
  }
}
