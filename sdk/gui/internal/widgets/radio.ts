// Retained Radio widget infrastructure (#950).

import { CheckControl } from "./check-control.ts";

/**
 * One of a set of options, only one of which is on: the radios with the same group name are a set.
 */
export class Radio extends CheckControl {
  /** Makes a radio, on or off. */
  constructor(checked = false) {
    super("radio", checked);
  }

  /** Sets the name of the set this radio belongs to. */
  group(value: string): this {
    return this.control({ group: value });
  }
}
