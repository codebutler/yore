// ComboBox — a drop-down list of one-line texts the user picks one of, over
// Select: the same items and selection as a ListBox, in a drop-down.

import { computed, effect } from "../../../std/signal.ts";
import { Select } from "./select.ts";
import { StringListWidget } from "./string-list-widget.ts";

/**
 * A drop-down list of one-line texts the user picks one of: the same
 * options, sorting and selection as a ListBox, shown in a drop-down.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for ComboBox
 * var size = ComboBox.new(["Small", "Medium", "Large"])
 * size.selectedIndex = 2
 * System.print(size.selectedOption) //> Large
 * ```
 *
 * @wren-control icon=wrench-combobox size=120x26 min=40x20 event=Change
 * @wren-category Lists
 */
export class ComboBox extends StringListWidget {
  protected readonly owner = "ComboBox";
  #select = new Select().fill().minW(0).size("inherit");

  /** Makes a drop-down of those options. */
  constructor(options: string[] = []) {
    super("box");
    this.flexCol().size(16).append(this.#select);
    const state = this.listState;
    this.#select
      .bindOptions(
        computed(() => state.get().items.map((label, index) => ({ value: String(index), label }))),
      )
      .onChange((value) => this.picked(value === "" ? null : Number(value)));
    this.own(
      effect(() => {
        const at = state.get().selectedIndex;
        this.#select.value(at === null ? "" : String(at));
      }),
    );
    this.options(options);
  }

  /** Gives the drop-down the keyboard focus. */
  override focus(preventScroll = false): this {
    this.#select.focus(preventScroll);
    return this;
  }

  /** Lets the user pick (or, given false, greys the drop-down out). */
  override enabled(value = true): this {
    this.#select.enabled(value);
    return super.enabled(value);
  }
}
