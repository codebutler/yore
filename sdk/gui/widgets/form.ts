// Retained semantic form container.

import { RWidget } from "./widget.ts";

export class RForm extends RWidget {
  constructor() {
    super("form");
  }

  onSubmit(handler: () => void): this {
    return this.onSubmitEvent(() => {
      handler();
      return { type: "prevent-default" };
    });
  }
}
