// Retained Span widget (#950).

import { Label } from "./label.ts";

export class Span extends Label {
  constructor(text?: string) {
    super(text, "text-run");
  }
}
