// Retained semantic group of fields that submit together.

import { Widget } from "./widget.ts";

/**
 * Fields that submit together: Enter in one of them raises onSubmit.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for FieldGroup, Input
 * var form = FieldGroup.new().child(Input.new())
 * form.onSubmit {|e| System.print("sent") }
 * ```
 *
 * @wren-control icon=checklist size=240x80 min=40x20 event=Submit
 * @wren-category Layout
 * @wren-container
 */
export class FieldGroup extends Widget {
  /** Makes an empty group. */
  constructor() {
    super("form");
  }

  /**
   * The user submitted the group (Enter in one of its fields).
   *
   * @wren-design
   */
  onSubmit(handler: () => void): this {
    return this.onSubmitEvent(() => {
      handler();
      return { type: "prevent-default" };
    });
  }
}
