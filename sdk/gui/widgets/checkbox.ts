// Retained Checkbox widget infrastructure (#950).

import { CheckControl } from "./check-control.ts";

export class Checkbox extends CheckControl {
  constructor(label?: string, checked = false) {
    super("checkbox", checked, label);
  }
}
