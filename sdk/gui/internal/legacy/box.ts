// Legacy DOM-backed Box.
import { Widget } from "./widget.ts";

export class Box extends Widget {
  constructor() {
    super("div");
  }
}
