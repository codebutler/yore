// Retained Heading widget (#950).

import { RWidget } from "./widget.ts";

export class RHeading extends RWidget {
  constructor(level: 1 | 2 | 3 | 4 | 5 | 6, text?: string) {
    super("heading");
    this.content({ headingLevel: level }).semantics({ role: "heading" });
    if (text !== undefined) this.text(text);
  }
}
