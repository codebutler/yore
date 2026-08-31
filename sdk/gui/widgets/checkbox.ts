// Retained Checkbox widget infrastructure (#950).

import { RCheckControl } from "./check-control.ts";

export class RCheckbox extends RCheckControl {
  constructor(label?: string, checked = false) {
    super("checkbox", checked, label);
  }
}
