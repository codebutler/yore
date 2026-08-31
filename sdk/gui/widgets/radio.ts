// Retained Radio widget infrastructure (#950).

import { RCheckControl } from "./check-control.ts";

export class RRadio extends RCheckControl {
  constructor(checked = false) {
    super("radio", checked);
  }

  group(value: string): this {
    return this.control({ group: value });
  }
}
