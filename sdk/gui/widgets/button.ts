// Retained Button widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RIcon } from "./icon.ts";
import { RSpan } from "./span.ts";
import { RWidget } from "./widget.ts";

export class RButton extends RWidget {
  constructor(
    recipe:
      | "button"
      | "tool-button"
      | "ghost-button"
      | "segmented-item"
      | "segmented-pill-item"
      | "tab" = "button",
  ) {
    super("button", recipe);
    this.control({ enabled: true }).semantics({ role: "button" });
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value });
  }

  bindPressed(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.semantics({ pressed: value.get() })));
  }

  tint(): this {
    return this.paint({ recipe: "tint-button" });
  }

  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6);
    this.child(new RIcon(name));
    if (label !== undefined) this.child(new RSpan(label));
    return this;
  }
}
