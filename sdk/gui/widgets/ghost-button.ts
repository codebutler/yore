// Retained GhostButton widget (#950).

import { RButton } from "./button.ts";

export class RGhostButton extends RButton {
  constructor(label?: string) {
    super("ghost-button");
    if (label !== undefined) this.text(label);
  }
}

/** Vertical icon-over-label action used by application toolbars. */
