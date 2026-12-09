// Retained Radio widget infrastructure (#950).

import { CheckControl } from "./check-control.ts";

/**
 * One of a set of options, only one of which is on: the radios with the same group name are a set.
 *
 * @wren-control icon=wrench-radio size=120x24 min=16x16 rows=text,verticalAlignment event=Click order=80
 * @wren-category Common
 * @wren-exclusive-group group
 * @wren-placed overflow=hidden nowrap
 */
export class Radio extends CheckControl {
  /** Makes a radio, on or off. */
  constructor(checked = false) {
    super("radio", checked);
  }

  /**
   * Turns the radio on or off. Only one radio of a set is on at a time.
   *
   * @wren-design exclusive=container
   */
  override checked(value: boolean): this {
    return super.checked(value);
  }

  /** Sets the name of the set this radio belongs to. */
  group(value: string | null): this {
    return this.control({ group: value ?? undefined });
  }

  /** The name of the set this radio belongs to, or null where none was given. */
  getGroup(): string | null {
    return this.state.control.group ?? null;
  }
}
