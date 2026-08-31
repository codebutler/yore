// Retained StatTile widget (#950).

import type { ReadSignal } from "../reactive.ts";
import { RBox } from "./box.ts";
import { RLabel } from "./label.ts";
import { rForeground } from "./widget.ts";

export class RStatTile extends RBox {
  readonly valueWidget: RLabel;

  constructor(label: string, value: string | number | ReadSignal<string>) {
    super();
    this.flexCol().gap(2).padY(6).padX(8).bg(rForeground(0.04));
    this.valueWidget = new RLabel().tabularNums().size(16);
    if (typeof value === "string" || typeof value === "number") {
      this.valueWidget.text(String(value));
    } else {
      this.valueWidget.bindText(value);
    }
    this.child(new RLabel(label).color(rForeground(0.6)).size(11).uppercase().letterSpacing(0.06));
    this.child(this.valueWidget);
  }
}
