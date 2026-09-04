import { Widget } from "../../widgets/widget.ts";

/** Semantic root mounted inside the window body's isolated renderer surface. */
export class WindowBodyContent extends Widget {
  constructor() {
    super("box");
    this.display("contents");
  }
}
