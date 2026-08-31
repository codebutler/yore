// Retained ScrollView widget (#950).

import { RWidget } from "./widget.ts";

export class RScrollView extends RWidget {
  constructor() {
    super("scroll-view", "scroll-region");
    this.flexCol().scrollY();
  }
}
