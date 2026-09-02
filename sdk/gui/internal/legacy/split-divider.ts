import { Box } from "./box.ts";

/** Private legacy splitter hit target. */
export class SplitDivider extends Box {
  dragging(on: boolean): this {
    this.node.classList.toggle("is-dragging", on);
    return this;
  }
}
