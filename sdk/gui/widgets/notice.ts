// Retained Notice widget (#950).

import { RBox } from "./box.ts";
import { rAccent, rDanger } from "./widget.ts";

export class RNotice extends RBox {
  constructor(tone: "info" | "error" = "info") {
    super();
    if (tone === "error") this.borderLeft(rDanger(), 3).bg(rDanger(0.08));
    else this.borderLeft(rAccent(0.5), 3).bg(rAccent(0.06));
  }
}
