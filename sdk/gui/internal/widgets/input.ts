// Retained Input widget infrastructure (#950).

import { Style } from "../style.ts";
import { TextControl } from "./text-control.ts";
import { accentColor, foregroundColor, inputColor, windowColor } from "./widget.ts";

/** How a text field is made: `bare`, with no chrome of its own. */
export interface InputOptions {
  bare?: boolean;
}

/** The numbers a field or slider takes: from min to max, in steps of step. */
export interface NumericRange {
  min: number;
  max: number;
  step?: number;
}

/** Limits for a number field, each optional. */
export interface NumericBounds {
  min?: number;
  max?: number;
  step?: number;
}

/**
 * A one-line text field.
 *
 * @wren-control icon=text-box size=120x26 min=20x18 rows=textAlign:Alignment event=Input
 * @wren-category Common
 */
export class Input extends TextControl {
  /** Makes a text field; `bare` leaves off its border and background. */
  constructor(opts: InputOptions = {}) {
    super("text-field", opts.bare ? "bare-input" : "input");
    this.minW(0);
    if (!opts.bare) this.grow().h(26);
  }

  /** Makes the field take numbers between min and max (in steps of step). */
  numeric(opts: NumericRange): this {
    return this.control({
      inputType: "number",
      min: opts.min,
      max: opts.max,
      step: opts.step ?? 1,
    });
  }

  /**
   * Hides what is typed (or, given false, shows it again).
   *
   * @wren-design
   */
  password(value = true): this {
    return this.control({ inputType: value ? "password" : "text" });
  }

  /** Whether what is typed is hidden. */
  isPassword(): boolean {
    return this.state.control.inputType === "password";
  }

  /** `"color"` is deliberately absent — use the toolkit's `ColorPicker` —
   * and so is `"search"`: a search box is a `SearchField`, whose clear
   * button every renderer draws (a browser's own × drew only in the DOM). */
  type(value: "text" | "url" | "date" | "time" | "number" | "password"): this {
    return this.control({ inputType: value });
  }

  /** Sets the smallest and largest number the field takes, and its step. */
  numericBounds(opts: NumericBounds): this {
    return this.control({ min: opts.min, max: opts.max, step: opts.step });
  }

  /** The historical flat-input class lost its transparent resting face to
   * the more-specific global input rule. Preserve what main actually paints:
   * standard input chrome at rest, with the class's hover/focus refinements. */
  flat(): this {
    return this.uiFont()
      .size(14)
      .letterSpacing(0.03)
      .paintForeground(foregroundColor(0.9))
      .paintBackground(inputColor())
      .border(accentColor(0.4))
      .padY(4)
      .padX(6)
      .boxBorder()
      .minW(0)
      .hover(new Style().background(accentColor(0.06)).border(accentColor(0.25)))
      .focusStyle(
        new Style()
          .background(windowColor())
          .border(accentColor(0.55))
          .foreground(foregroundColor())
          .outline(accentColor(0.6), 1, -1),
      );
  }
}
