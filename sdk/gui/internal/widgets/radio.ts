// Retained Radio widget infrastructure (#950).

import { CheckControl } from "./check-control.ts";

export class Radio extends CheckControl {
  constructor(checked = false) {
    super("radio", checked);
  }

  group(value: string): this {
    return this.control({ group: value });
  }
}
