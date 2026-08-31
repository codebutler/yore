// Retained OptionGroup widget (#950).

import type { RSelectOption } from "./select-types.ts";
import { ROption } from "./option.ts";
import { RWidget } from "./widget.ts";

export class ROptionGroup extends RWidget {
  constructor(label: string, options: readonly RSelectOption[]) {
    super("option-group");
    this.content({ text: label })
      .semantics({ role: "group", label })
      .children(
        options.map((option) => new ROption(option.value, option.label, option.trailingIcon)),
      );
  }
}
