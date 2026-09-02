// Retained Stack widget (#950).

import { RetainedNode } from "../retained.ts";
import { Widget, insets } from "./widget.ts";

export class Stack extends Widget {
  constructor() {
    super("stack");
    this.layout({ mode: "stack" });
  }

  override append(child: RetainedNode): this {
    child.layout({ position: "absolute", inset: insets(0) });
    return super.append(child);
  }
}
