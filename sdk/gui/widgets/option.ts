// Retained Option widget (#950).

import { RWidget } from "./widget.ts";

export class ROption extends RWidget {
  constructor(value: string, label: string, trailingIcon?: string) {
    super("option");
    this.content({ text: label, trailingIcon }).control({ value }).semantics({ role: "option" });
  }
}
