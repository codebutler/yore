// Retained Button widget (#950).

import type { StyledContent } from "../../styled-text.ts";
import { captionContent } from "../mnemonic.ts";
import { Icon } from "./icon.ts";
import { Text } from "./text.ts";
import { Style } from "../style.ts";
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

/** A dialog button's role: the primary (default) action, and the mobile face. */
export interface DialogButtonOptions {
  primary?: boolean;
  mobile?: boolean;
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

  /** Gives the button the tinted face of a secondary action. */
  tint(): this {
    return this.paint({ recipe: "tint-button" });
  }

  /** Gives the button a dialog's button face; `primary` marks the one Enter presses. */
  dialog(opts: DialogButtonOptions = {}): this {
    this.font("inherit")
      .size(15)
      .letterSpacing(0.05)
      .paintBackground(buttonColor())
      .paintForeground(foregroundColor(0.9))
      .border(foregroundColor(0.55))
      .rounded(0)
      .minW(72)
      .padY(3)
      .padX(16)
      .cursor("pointer")
      .hover(
        new Style()
          .background(accentColor(0.12))
          .border(accentColor(0.7))
          .foreground(accentColor()),
      )
      .active(
        new Style()
          .background(accentColor(0.12))
          .border(accentColor(0.7))
          .foreground(accentColor()),
      )
      .focusStyle(new Style().outline(accentColor(0.55), 1, 2, "dashed"));
    if (opts.primary) {
      this.paintBackground(accentColor(0.18))
        .border(accentColor(0.7))
        .paintForeground(accentColor(0.95))
        .hover(
          new Style()
            .background(accentColor(0.28))
            .border(accentColor(0.7))
            .foreground(accentColor(0.95)),
        )
        .active(
          new Style()
            .background(accentColor(0.28))
            .border(accentColor(0.7))
            .foreground(accentColor(0.95)),
        );
    }
    if (opts.mobile) this.flex("1 1 auto").minW(0).size(16).padY(12).padX(18).minH(48);
    return this;
  }

  /** Puts an icon (and a label, if given) on the button. */
  icon(name: string, label?: string): this {
    this.tint().flexRow().gap(6);
    this.child(new Icon(name));
    if (label !== undefined) this.child(new Text(label).style("inline"));
    return this;
  }
}
