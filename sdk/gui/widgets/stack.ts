// Retained Stack widget (#950).

import { RetainedNode } from "../retained.ts";
import { RWidget, insets } from "./widget.ts";

export class RStack extends RWidget {
  constructor() {
    super("stack");
    this.layout({ mode: "stack" });
  }

  override append(child: RetainedNode): this {
    child.layout({ position: "absolute", inset: insets(0) });
    return super.append(child);
  }
}
