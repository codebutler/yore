// Retained GhostButton widget (#950).

import { Button } from "./button.ts";

export class GhostButton extends Button {
  constructor(label?: string) {
    super("ghost-button");
    if (label !== undefined) this.text(label);
  }
}

/** Vertical icon-over-label action used by application toolbars. */
