import { Widget } from "./widget.ts";

/** Isolated application-content host owned by a semantic Window. */
export class WindowBody extends Widget {
  constructor() {
    super("window-body");
    this.flexCol().growAuto().minH(0);
  }
}
