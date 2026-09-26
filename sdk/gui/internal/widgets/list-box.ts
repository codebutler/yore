// ListBox — a list of one-line texts the user picks one of, over SelectList.
// A row is picked when the button goes down on it, as desktop list boxes do,
// so a press that goes on to drag has already picked the row it started on.

import { computed } from "../../../std/signal.ts";
import { SelectList } from "./select-list.ts";
import { StringListWidget } from "./string-list-widget.ts";
import { foregroundColor } from "./widget.ts";

/**
 * A list of one-line texts the user picks one of. Options are changed by
 * index (`addOption`, `insertOption`, `setOption`, `removeOptionAt`,
 * `clearOptions`) or all at once (`options`); `sorted` shows them in
 * alphabetical order. The pick is `selectedIndex` (or `selectedOption`, its
 * text); `onChange` reports the user's.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for ListBox
 * var fruit = ListBox.new(["pear", "apple"]).sorted(true).addOption("fig")
 * fruit.selectedOption = "fig"
 * System.print(fruit.options) //> [apple, fig, pear]
 * System.print(fruit.selectedIndex) //> 1
 * ```
 *
 * @wren-control icon=list-box size=120x90 min=30x24 event=Change
 * @wren-category Lists
 */
export class ListBox extends StringListWidget {
  protected readonly owner = "ListBox";
  #list = new SelectList<number>()
    .empty("")
    .selectOnPress()
    .grow()
    .minH(0)
    .scrollY()
    .size("inherit")
    .boxBorder()
    .border(foregroundColor(0.35));
  #doubleClick: ((index: number) => void)[] = [];

  /** Makes a list of those options. */
  constructor(options: string[] = []) {
    super("box");
    this.flexCol().size(16).append(this.#list);
    const state = this.listState;
    this.#list
      .bindRows(computed(() => state.get().items.map((label, id) => ({ id, label }))))
      .bindValue(computed(() => state.get().selectedIndex))
      .onChange((index) => this.picked(index))
      .onItemDoubleClick((index) => {
        for (const fn of this.#doubleClick) fn(index);
      });
    this.options(options);
  }

  /**
   * The user double-clicked an option: its index.
   *
   * @wren-design
   */
  onItemDoubleClick(handler: (index: number) => void): this {
    this.#doubleClick.push(handler);
    return this;
  }

  /** Gives the list the keyboard focus. */
  override focus(preventScroll = false): this {
    this.#list.focus(preventScroll);
    return this;
  }
}
