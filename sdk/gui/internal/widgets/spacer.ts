// Retained Spacer widget (#950).

import { Widget } from "./widget.ts";

/**
 * Empty space that grows to push its neighbours apart in a row or column.
 *
 * @wren-control icon=expand size=40x20 min=4x4
 * @wren-category Layout
 */
export class Spacer extends Widget {
  /** Makes a spacer. */
  constructor() {
    super("box");
    // Match the public toolkit Spacer's historical `flex: 1 1 auto`.
    // The item has no content, but retaining the auto basis avoids changing
    // flex distribution if a caller applies dimensions later in its chain.
    this.growAuto();
  }
}
