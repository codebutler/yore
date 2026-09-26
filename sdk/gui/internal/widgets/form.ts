// Retained semantic form container.

import { Widget } from "./widget.ts";

export class Form extends Widget {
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
