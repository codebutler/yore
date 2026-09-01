// Retained Button widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RIcon } from "./icon.ts";
import { RSpan } from "./span.ts";
import { RWidget, rAccent, rButton, rForeground } from "./widget.ts";

type ButtonRecipe =
  | "button"
  | "tool-button"
  | "ghost-button"
  | "segmented-item"
  | "segmented-pill-item"
  | "tab";

function isButtonRecipe(value: string): value is ButtonRecipe {
  return (
    value === "button" ||
    value === "tool-button" ||
    value === "ghost-button" ||
    value === "segmented-item" ||
    value === "segmented-pill-item" ||
    value === "tab"
  );
}

export class RButton extends RWidget {
  constructor(labelOrRecipe?: string) {
    const recipe = labelOrRecipe && isButtonRecipe(labelOrRecipe) ? labelOrRecipe : "button";
    super("button", recipe);
    this.control({ enabled: true, buttonType: "button" }).semantics({ role: "button" });
    if (labelOrRecipe !== undefined && !isButtonRecipe(labelOrRecipe)) this.text(labelOrRecipe);
  }

  type(value: "button" | "submit" | "reset"): this {
    return this.control({ buttonType: value });
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  disabled(value = true): this {
    return this.control({ enabled: !value });
  }

  isDisabled(): boolean {
    return this.state.control.enabled === false;
  }

  bindPressed(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.semantics({ pressed: value.get() })));
  }

  tint(): this {
    return this.paint({ recipe: "tint-button" });
  }

  dialog(opts: { primary?: boolean; mobile?: boolean } = {}): this {
    this.font("inherit")
      .size(15)
      .letterSpacing(0.05)
      .bg(rButton())
      .color(rForeground(0.9))
      .border(rForeground(0.55))
      .rounded(0)
      .minW(72)
      .padY(3)
      .padX(16)
      .cursor("pointer")
      .hover((style) => style.bg(rAccent(0.12)).border(rAccent(0.7)).color(rAccent()))
      .active((style) => style.bg(rAccent(0.12)).border(rAccent(0.7)).color(rAccent()))
      .focusStyle((style) => style.outline(rAccent(0.55), 1, 2, "dashed"));
    if (opts.primary) {
      this.bg(rAccent(0.18))
        .border(rAccent(0.7))
        .color(rAccent(0.95))
        .hover((style) => style.bg(rAccent(0.28)).border(rAccent(0.7)).color(rAccent(0.95)))
        .active((style) => style.bg(rAccent(0.28)).border(rAccent(0.7)).color(rAccent(0.95)));
    }
    if (opts.mobile) this.flex("1 1 auto").minW(0).size(16).padY(12).padX(18).minH(48);
    return this;
  }

  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6);
    this.child(new RIcon(name));
    if (label !== undefined) this.child(new RSpan(label));
    return this;
  }
}
