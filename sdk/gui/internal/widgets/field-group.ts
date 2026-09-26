// Retained semantic group of fields that submit together.

import { Widget } from "./widget.ts";

/** Fields that submit together: Enter in one of them raises onSubmit. */
export class FieldGroup extends Widget {
  /** Makes an empty group. */
  constructor() {
    super("form");
  }

  /** The user submitted the group (Enter in one of its fields). */
  onSubmit(handler: () => void): this {
    return this.onSubmitEvent(() => {
      handler();
      return { type: "prevent-default" };
    });
  }
}
