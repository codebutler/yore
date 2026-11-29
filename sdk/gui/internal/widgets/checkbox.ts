// Retained Checkbox widget infrastructure (#950).

import { CheckControl } from "./check-control.ts";

/**
 * A box the user ticks and unticks, with a caption.
 *
 * @wren-control icon=checkbox-on size=120x24 min=16x16 rows=text,verticalAlignment event=Click order=70
 * @wren-category Common
 * @wren-placed overflow=hidden nowrap
 */
export class Checkbox extends CheckControl {
  /** Makes a checkbox with a caption, ticked or not. */
  constructor(label?: string, checked = false) {
    super("checkbox", checked, label);
  }
}
