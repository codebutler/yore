// Retained StatTile widget (#950).

import type { ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Label } from "./label.ts";
import { foregroundColor } from "./widget.ts";

export class StatTile extends Box {
  readonly valueWidget: Label;

  constructor(label: string, value: string | number | ReadSignal<string>) {
    super();
    this.flexCol().gap(2).padY(6).padX(8).bg(foregroundColor(0.04));
    this.valueWidget = new Label().tabularNums().size(16);
    if (typeof value === "string" || typeof value === "number") {
      this.valueWidget.text(String(value));
    } else {
      this.valueWidget.bindText(value);
    }
    this.child(
      new Label(label).color(foregroundColor(0.6)).size(11).uppercase().letterSpacing(0.06),
    );
    this.child(this.valueWidget);
  }
}
