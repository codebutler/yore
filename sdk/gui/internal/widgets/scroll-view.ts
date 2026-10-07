// Retained ScrollView widget (#950).

import { Widget } from "./widget.ts";

export class ScrollView extends Widget {
  constructor() {
    super("scroll-view", "scroll-region");
    this.relative().flexCol().scrollY();
  }
}
