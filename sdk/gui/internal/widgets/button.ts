// Retained Button widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { StyledContent } from "../../styled-text.ts";
import { captionContent } from "../mnemonic.ts";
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

/**
 * A push button: the user clicks it (or presses Enter or Space on it) to act.
 *
 * @example
 * ```ts
 * import { Button } from "../../sdk/gui/toolkit.ts";
 * import { alertDialog } from "../../sdk/system/dialog.ts";
 * const hello = new Button("&Hello"); // Alt+H presses it too
 * hello.onClick(() => alertDialog("Hello!", { parent: window }));
 * window.child(hello);
 * ```
 *
 * @wren-control icon=wrench-button size=100x30 min=20x20 rows=text,verticalAlignment event=Click
 * @wren-category Common
 */
export class Button extends Widget {
  #caption: string | null = null;

  /** Makes a button with a label. */
  constructor(labelOrRecipe?: string) {
    const recipe = labelOrRecipe && isButtonRecipe(labelOrRecipe) ? labelOrRecipe : "button";
    super("button", recipe);
    this.control({ enabled: true, buttonType: "button" }).semantics({ role: "button" });
    if (labelOrRecipe !== undefined && !isButtonRecipe(labelOrRecipe)) this.text(labelOrRecipe);
  }

  /**
   * Sets the button's caption. An `&` before a letter or digit makes it the
   * access key: `&Save` shows Save with the S underlined, and Alt+S presses
   * the button. `&&` is an ampersand.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Button
   * var save = Button.new("&Save")
   * System.print(save.text) //> &Save
   * ```
   *
   * @example
   * ```ts
   * import { Button } from "../../sdk/gui/toolkit.ts";
   * const save = new Button().text("&Save"); // Alt+S presses it
   * save.getText(); // "&Save"
   * ```
   *
   * @wren-default NAME
   */
  override text(value: StyledContent): this {
    const { content, key } = captionContent(value);
    this.#caption = typeof value === "string" ? value : null;
    super.text(content);
    return this.semantics({ accessKey: key ?? undefined });
  }

  /** The caption as it was set, its `&` included. */
  override getText(): string {
    return this.#caption ?? super.getText();
  }

  /** Where the caption sits between the top and bottom ("middle" where none
   *  was set: a push button centres its caption). */
  override getVerticalAlignment(): "top" | "middle" | "bottom" {
    return this.state.layout.verticalAlignment ?? "middle";
  }

  /** Sets what the button does in a form: "button" (nothing more), "submit" or "reset". */
  type(value: "button" | "submit" | "reset"): this {
    return this.control({ buttonType: value });
  }

  bindPressed(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.semantics({ pressed: value.get() })));
  }

  /** Gives the button the tinted face of a secondary action. */
  tint(): this {
    return this.paint({ recipe: "tint-button" });
  }

  /** Gives the button a dialog's button face; `primary` marks the one Enter presses. */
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

  /** Puts an icon (and a label, if given) on the button. */
  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6);
    this.child(new Icon(name));
    if (label !== undefined) this.child(new Span(label));
    return this;
  }
}
