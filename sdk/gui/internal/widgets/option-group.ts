// Retained OptionGroup widget (#950).

import type { SelectOption } from "./select-types.ts";
import { Option } from "./option.ts";
import { Widget } from "./widget.ts";

export class OptionGroup extends Widget {
  constructor(label: string, options: readonly SelectOption[]) {
    super("option-group");
    this.content({ text: label })
      .semantics({ role: "group", label })
      .children(
        options.map((option) => new Option(option.value, option.label, option.trailingIcon)),
      );
  }
}
