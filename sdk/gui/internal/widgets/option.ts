// Retained Option widget (#950).

import { Widget } from "./widget.ts";

export class Option extends Widget {
  constructor(value: string, label: string, trailingIcon?: string) {
    super("option");
    this.content({ text: label, trailingIcon }).control({ value }).semantics({ role: "option" });
  }
}
