// Retained GhostButton widget (#950).

import { Button } from "./button.ts";

/**
 * A button with no chrome of its own: a row's inline action, a close glyph.
 * Pair it with `reveal()` inside a `group()` row to show it on hover.
 *
 * @wren-control icon=mouse size=90x22 min=16x16 event=Click
 * @wren-category Common
 */
export class GhostButton extends Button {
  /** Makes a chromeless button, with a text label if one is given. */
  constructor(label?: string) {
    super("ghost-button");
    if (label !== undefined) this.text(label);
  }
}

/** Vertical icon-over-label action used by application toolbars. */
