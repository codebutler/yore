// Retained Button widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import { Icon } from "./icon.ts";
import { Span } from "./span.ts";
import { Widget, accentColor, buttonColor, foregroundColor } from "./widget.ts";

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

export class Button extends Widget {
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
      .bg(buttonColor())
      .color(foregroundColor(0.9))
      .border(foregroundColor(0.55))
      .rounded(0)
      .minW(72)
      .padY(3)
      .padX(16)
      .cursor("pointer")
      .hover((style) => style.bg(accentColor(0.12)).border(accentColor(0.7)).color(accentColor()))
      .active((style) => style.bg(accentColor(0.12)).border(accentColor(0.7)).color(accentColor()))
      .focusStyle((style) => style.outline(accentColor(0.55), 1, 2, "dashed"));
    if (opts.primary) {
      this.bg(accentColor(0.18))
        .border(accentColor(0.7))
        .color(accentColor(0.95))
        .hover((style) =>
          style.bg(accentColor(0.28)).border(accentColor(0.7)).color(accentColor(0.95)),
        )
        .active((style) =>
          style.bg(accentColor(0.28)).border(accentColor(0.7)).color(accentColor(0.95)),
        );
    }
    if (opts.mobile) this.flex("1 1 auto").minW(0).size(16).padY(12).padX(18).minH(48);
    return this;
  }

  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6);
    this.child(new Icon(name));
    if (label !== undefined) this.child(new Span(label));
    return this;
  }
}
