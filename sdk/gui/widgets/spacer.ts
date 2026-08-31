// Retained Spacer widget (#950).

import { RBox } from "./box.ts";

export class RSpacer extends RBox {
  constructor() {
    super();
    // Match the public toolkit Spacer's historical `flex: 1 1 auto`.
    // The item has no content, but retaining the auto basis avoids changing
    // flex distribution if a caller applies dimensions later in its chain.
    this.growAuto();
  }
}
