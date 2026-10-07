// Retained ViewToggle widget (#950).

import { Style } from "../style.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Icon } from "./icon.ts";
import { accentColor, foregroundColor } from "./widget.ts";

/** One view: the value it selects, its glyph and its name (the tooltip). */
export interface ViewToggleOption<T extends string> {
  /** What selecting the view makes the toggle's value. */
  readonly value: T;
  /** The button's glyph. */
  readonly icon: string;
  /** The view's name, shown as the tooltip. */
  readonly label: string;
}

/** The usual pair: a list view and an icon view. */
const LIST_AND_ICONS: readonly ViewToggleOption<string>[] = [
  { value: "list", icon: "bulletlist", label: "List view" },
  { value: "icons", icon: "grid-2x2", label: "Icon view" },
];

/**
 * The bordered pair (or row) of icon buttons that switches a list between
 * views — list and icons. Its `value` is the selected view's; a click changes
 * it and reports the new one through `onChange`.
 *
 * @example
 * ```wren
 * import "gui/bars" for ViewToggle
 * var view = ViewToggle.new([
 *   {"value": "list", "icon": "list", "label": "List"},
 *   {"value": "icons", "icon": "grid-2x2", "label": "Icons"}
 * ])
 * System.print(view.value) //> list
 * ```
 *
 * @wren-control icon=grid-2x2 size=58x24 min=28x18 event=Change
 * @wren-category Bars
 */
export class ViewToggle<T extends string = string> extends Box {
  readonly #current;
  readonly #changeCallbacks: Array<(value: T) => void> = [];

  /** Makes the toggle over `options` (List and Icons when none are given), the first selected. */
  constructor(
    options: readonly ViewToggleOption<NoInfer<T>>[] = LIST_AND_ICONS as readonly ViewToggleOption<
      NoInfer<T>
    >[],
  ) {
    super();
    const current = signal<T>((options[0]?.value ?? "") as T);
    this.#current = current;
    this.flexRow()
      .items("stretch")
      .flexNone()
      .border(accentColor(0.35))
      .paintBackground(accentColor(0.06));

    options.forEach((option, index) => {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      const button = new Button()
        .look("ghost")
        .inlineFlex()
        .flexNone()
        .justify("center")
        .minW(0)
        .w(28)
        .p(0)
        .rounded(0)
        .noBorder()
        .lineHeight(1)
        .foreground(foregroundColor())
        .hover(new Style().background(accentColor(0.12)))
        .tooltip(option.label)
        .ariaLabel(option.label)
        .bindPressed(selected)
        .selectedStyle(new Style().background(accentColor(0.22)).foreground(accentColor()))
        .child(new Icon(option.icon).w(16).h(16))
        .onClick(() => {
          if (current.get() === option.value) return;
          current.set(option.value);
          for (const callback of this.#changeCallbacks) callback(option.value);
        });
      if (index > 0) button.borderLeft(accentColor(0.35));
      this.child(button);
    });
  }

  /** Selects the view whose value is `value`. */
  value(value: T): this {
    this.#current.set(value);
    return this;
  }

  /** The selected view's value. */
  getValue(): T {
    return this.#current.get();
  }

  /** `value()` that follows a signal. */
  bindValue(value: ReadSignal<T>): this {
    return this.own(effect(() => this.value(value.get())));
  }

  /**
   * Runs when the user selects another view, with its value.
   *
   * @wren-design
   */
  onChange(callback: (value: T) => void): this {
    this.#changeCallbacks.push(callback);
    return this;
  }
}
